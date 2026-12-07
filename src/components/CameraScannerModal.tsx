import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  Check,
  Flashlight,
  FlipHorizontal,
  ImagePlus,
  RefreshCw,
  RotateCcw,
  ScanLine,
  Timer,
  Trash2,
  X,
  ZoomIn,
} from 'lucide-react';
import {
  DEFAULT_ADJUSTMENTS,
  type CaptureQualityMetrics,
  type FilterPreset,
  type QuadPoints,
  type ScanPage,
} from '../types/document';
import {
  assessCaptureQuality,
  computeQuadStability,
  detectDocumentQuadFromGrayscale,
  FULL_FRAME_QUAD,
} from '../vision/perspective';
import { imageDataToGrayscale, processPageNonDestructive } from '../vision/imageProcessor';
import { composeTwoSideIdSheet, splitBookSpreadImage } from '../vision/idAndBookLayout';
import { detectBarcodesInElement, parseQrPayload, type ParsedQrPayload } from '../vision/qrScanner';
import { renderDeskCameraSampleCanvas } from '../storage/seedDocuments';

interface CameraScannerModalProps {
  initialMode?: string;
  defaultFilter: FilterPreset;
  autoCaptureDefault: boolean;
  batchPageLimit: number;
  onClose: () => void;
  onCompleteCapture: (pages: ScanPage[], mode: string) => void;
}

const SCAN_MODES = ['Document', 'ID Card', 'Book Split', 'QR Code', 'Receipt', 'Form', 'Whiteboard', 'Business Card'] as const;

export const CameraScannerModal: React.FC<CameraScannerModalProps> = ({
  initialMode = 'Document',
  defaultFilter,
  autoCaptureDefault,
  batchPageLimit,
  onClose,
  onCompleteCapture,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const analysisCanvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [sourceMode, setSourceMode] = useState<'camera' | 'studio'>('studio');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [flashOn, setFlashOn] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [timerSec, setTimerSec] = useState<0 | 3 | 5>(0);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [autoCapture, setAutoCapture] = useState(autoCaptureDefault);
  const [scanMode, setScanMode] = useState<string>(initialMode);
  const [studioSample, setStudioSample] = useState<'invoice' | 'receipt' | 'form'>(
    initialMode === 'Receipt' ? 'receipt' : initialMode === 'Form' ? 'form' : 'invoice'
  );
  const [studioDataUrl, setStudioDataUrl] = useState<string>('');

  const [detectedQuad, setDetectedQuad] = useState<QuadPoints>(FULL_FRAME_QUAD);
  const [quadConfidence, setQuadConfidence] = useState(0);
  const [stabilityFrames, setStabilityFrames] = useState(0);
  const [quality, setQuality] = useState<CaptureQualityMetrics>({
    sharpnessScore: 76,
    isBlurry: false,
    meanBrightness: 150,
    isLowLight: false,
    glareRatio: 0.02,
    hasGlare: false,
    verdict: 'ready',
    message: 'Document boundaries detected',
  });

  const [capturedPages, setCapturedPages] = useState<ScanPage[]>([]);
  const [isProcessingShot, setIsProcessingShot] = useState(false);
  const [limitNotice, setLimitNotice] = useState<string | null>(null);
  const [pendingIdFront, setPendingIdFront] = useState<string | null>(null);
  const [qrResult, setQrResult] = useState<ParsedQrPayload | null>(null);
  const [qrInputDraft, setQrInputDraft] = useState<string>('https://novascan.app/docs');

  const prevQuadRef = useRef<QuadPoints | null>(null);

  // Render Studio desk sample when in Studio mode
  useEffect(() => {
    const sample = renderDeskCameraSampleCanvas(studioSample);
    setStudioDataUrl(sample);

    // Run real Sobel edge detection on the studio sample image
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      const w = 180;
      const h = Math.round((img.height / img.width) * w);
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, w, h);
      const id = ctx.getImageData(0, 0, w, h);
      const gray = imageDataToGrayscale(id.data, w, h);
      const det = detectDocumentQuadFromGrayscale(gray, w, h);
      const qual = assessCaptureQuality(gray, w, h);
      setDetectedQuad(det.quad);
      setQuadConfidence(det.confidence);
      setQuality(qual);
    };
    img.src = sample;
  }, [studioSample]);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  }, []);

  const startCamera = useCallback(async () => {
    stopCamera();
    setCameraError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('Live camera API unavailable in this browser. Using Desk Sample Studio.');
      setSourceMode('studio');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode,
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setSourceMode('camera');
    } catch {
      setCameraError('Camera permission declined or no webcam found. Switched to Desk Sample Studio.');
      setSourceMode('studio');
    }
  }, [facingMode, stopCamera]);

  useEffect(() => {
    return () => stopCamera();
  }, [stopCamera]);

  // Apply flash/torch constraint when live camera is active
  const toggleFlash = async () => {
    const next = !flashOn;
    setFlashOn(next);
    const track = streamRef.current?.getVideoTracks()[0];
    if (track) {
      try {
        await track.applyConstraints({
          advanced: [{ torch: next } as MediaTrackConstraintSet],
        });
      } catch {
        // Torch not supported on desktop cameras; keep visual flash overlay
      }
    }
  };

  const captureCurrentFrame = useCallback(async () => {
    if (isProcessingShot) return;
    if (capturedPages.length >= batchPageLimit) {
      setLimitNotice(`Current plan allows up to ${batchPageLimit} pages per batch scan.`);
      return;
    }
    setLimitNotice(null);
    setIsProcessingShot(true);

    try {
      let fullResDataUrl = studioDataUrl;
      if (sourceMode === 'camera' && videoRef.current && videoRef.current.videoWidth > 0) {
        const v = videoRef.current;
        const c = document.createElement('canvas');
        c.width = v.videoWidth;
        c.height = v.videoHeight;
        const ctx = c.getContext('2d');
        if (ctx) {
          if (zoom > 1) {
            const zw = v.videoWidth / zoom;
            const zh = v.videoHeight / zoom;
            const zx = (v.videoWidth - zw) / 2;
            const zy = (v.videoHeight - zh) / 2;
            ctx.drawImage(v, zx, zy, zw, zh, 0, 0, c.width, c.height);
          } else {
            ctx.drawImage(v, 0, 0, c.width, c.height);
          }
          fullResDataUrl = c.toDataURL('image/jpeg', 0.94);
        }
      }

      if (!fullResDataUrl) return;

      // QR Code mode: run hardware BarcodeDetector or decode Studio QR sample
      if (scanMode === 'QR Code') {
        if (sourceMode === 'camera' && videoRef.current) {
          const detected = await detectBarcodesInElement(videoRef.current);
          if (detected.length > 0) {
            setQrResult(detected[0].parsed);
            return;
          }
        }
        setQrResult(parseQrPayload(qrInputDraft || 'WIFI:T:WPA;S:NovaScanStudio;P:Scan2026;;'));
        return;
      }

      const filterToApply: FilterPreset =
        scanMode === 'Whiteboard'
          ? 'clean_background'
          : scanMode === 'Business Card' || scanMode === 'ID Card'
          ? 'color'
          : defaultFilter;

      const processed = await processPageNonDestructive(fullResDataUrl, {
        quad: detectedQuad,
        rotation: 0,
        filter: filterToApply,
        adjustments: { ...DEFAULT_ADJUSTMENTS },
        maxDim: 1500,
      });

      // ID Card Two-Side Mode: capture Front then Back, compose printable A4 sheet
      if (scanMode === 'ID Card') {
        if (!pendingIdFront) {
          setPendingIdFront(processed.dataUrl);
          setLimitNotice('Front side captured! Flip the ID card and tap Shutter for the Back side.');
          return;
        }
        const composed = await composeTwoSideIdSheet(pendingIdFront, processed.dataUrl, {
          showLabels: true,
          showCutMarks: true,
        });
        const idPage: ScanPage = {
          id: `page-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          pageNumber: capturedPages.length + 1,
          originalDataUrl: composed.dataUrl,
          processedDataUrl: composed.dataUrl,
          width: composed.width,
          height: composed.height,
          quad: FULL_FRAME_QUAD,
          rotation: 0,
          filter: 'original',
          adjustments: { ...DEFAULT_ADJUSTMENTS },
          ocrText: '',
          annotations: [],
          createdAt: Date.now(),
        };
        setPendingIdFront(null);
        setCapturedPages((prev) => [...prev, idPage]);
        setLimitNotice('Two-side ID card arranged on printable A4 sheet.');
        return;
      }

      // Book Spread Split Mode: split captured spread into Left + Right sequential pages
      if (scanMode === 'Book Split') {
        const split = await splitBookSpreadImage(processed.dataUrl, 0.5, 0.015);
        const nowTs = Date.now();
        const leftPage: ScanPage = {
          id: `page-${nowTs}-L`,
          pageNumber: capturedPages.length + 1,
          originalDataUrl: split.left.dataUrl,
          processedDataUrl: split.left.dataUrl,
          width: split.left.width,
          height: split.left.height,
          quad: FULL_FRAME_QUAD,
          rotation: 0,
          filter: filterToApply,
          adjustments: { ...DEFAULT_ADJUSTMENTS },
          ocrText: '',
          annotations: [],
          createdAt: nowTs,
        };
        const rightPage: ScanPage = {
          id: `page-${nowTs}-R`,
          pageNumber: capturedPages.length + 2,
          originalDataUrl: split.right.dataUrl,
          processedDataUrl: split.right.dataUrl,
          width: split.right.width,
          height: split.right.height,
          quad: FULL_FRAME_QUAD,
          rotation: 0,
          filter: filterToApply,
          adjustments: { ...DEFAULT_ADJUSTMENTS },
          ocrText: '',
          annotations: [],
          createdAt: nowTs + 1,
        };
        setCapturedPages((prev) => [...prev, leftPage, rightPage]);
        setLimitNotice('Book spread split into 2 sequential pages.');
        return;
      }

      const newPage: ScanPage = {
        id: `page-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        pageNumber: capturedPages.length + 1,
        originalDataUrl: fullResDataUrl,
        processedDataUrl: processed.dataUrl,
        width: processed.width,
        height: processed.height,
        quad: detectedQuad,
        rotation: 0,
        filter: filterToApply,
        adjustments: { ...DEFAULT_ADJUSTMENTS },
        ocrText: '',
        annotations: [],
        createdAt: Date.now(),
      };

      setCapturedPages((prev) => [...prev, newPage]);
      setStabilityFrames(0);
    } finally {
      setIsProcessingShot(false);
    }
  }, [
    batchPageLimit,
    capturedPages.length,
    defaultFilter,
    detectedQuad,
    isProcessingShot,
    pendingIdFront,
    qrInputDraft,
    scanMode,
    sourceMode,
    studioDataUrl,
    zoom,
  ]);

  // Real-time CameraX-style ImageAnalysis loop when live webcam is active
  useEffect(() => {
    if (sourceMode !== 'camera') return;
    const interval = window.setInterval(() => {
      const video = videoRef.current;
      const canvas = analysisCanvasRef.current;
      if (!video || !canvas || video.readyState < 2 || video.videoWidth === 0) return;

      const w = 160;
      const h = Math.max(90, Math.round((video.videoHeight / video.videoWidth) * w));
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;

      ctx.drawImage(video, 0, 0, w, h);
      const id = ctx.getImageData(0, 0, w, h);
      const gray = imageDataToGrayscale(id.data, w, h);

      const det = detectDocumentQuadFromGrayscale(gray, w, h);
      const qual = assessCaptureQuality(gray, w, h);
      const stability = computeQuadStability(prevQuadRef.current, det.quad);
      prevQuadRef.current = det.quad;

      setDetectedQuad(det.quad);
      setQuadConfidence(det.confidence);
      setQuality(qual);

      if (autoCapture && det.confidence > 0.65 && qual.verdict === 'ready' && stability > 0.8) {
        setStabilityFrames((f) => {
          const next = f + 1;
          if (next >= 6) {
            void captureCurrentFrame();
            return 0;
          }
          return next;
        });
      } else {
        setStabilityFrames(0);
      }
    }, 280);

    return () => window.clearInterval(interval);
  }, [autoCapture, captureCurrentFrame, sourceMode]);

  const handleShutterClick = () => {
    if (timerSec === 0) {
      void captureCurrentFrame();
      return;
    }
    setCountdown(timerSec);
  };

  useEffect(() => {
    if (countdown === null) return;
    if (countdown <= 0) {
      setCountdown(null);
      void captureCurrentFrame();
      return;
    }
    const t = window.setTimeout(() => setCountdown((c) => (c !== null ? c - 1 : null)), 1000);
    return () => window.clearTimeout(t);
  }, [countdown, captureCurrentFrame]);

  const handleGalleryImport = async (files: FileList) => {
    setIsProcessingShot(true);
    setLimitNotice(null);
    try {
      const remaining = Math.max(0, batchPageLimit - capturedPages.length);
      const toProcess = Array.from(files).slice(0, remaining);
      if (files.length > remaining) {
        setLimitNotice(`Imported ${remaining} of ${files.length} pages (plan batch limit: ${batchPageLimit}).`);
      }

      const added: ScanPage[] = [];
      for (let i = 0; i < toProcess.length; i++) {
        const file = toProcess[i];
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });

        // Auto-detect edges on imported photo
        const img = new Image();
        await new Promise<void>((res, rej) => {
          img.onload = () => res();
          img.onerror = rej;
          img.src = dataUrl;
        });

        const c = document.createElement('canvas');
        const aw = 180;
        const ah = Math.max(90, Math.round((img.height / img.width) * aw));
        c.width = aw;
        c.height = ah;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        let quad = FULL_FRAME_QUAD;
        if (ctx) {
          ctx.drawImage(img, 0, 0, aw, ah);
          const gray = imageDataToGrayscale(ctx.getImageData(0, 0, aw, ah).data, aw, ah);
          const det = detectDocumentQuadFromGrayscale(gray, aw, ah);
          if (det.confidence > 0.5) quad = det.quad;
        }

        const processed = await processPageNonDestructive(dataUrl, {
          quad,
          rotation: 0,
          filter: defaultFilter,
          adjustments: { ...DEFAULT_ADJUSTMENTS },
          maxDim: 1500,
        });

        added.push({
          id: `page-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
          pageNumber: capturedPages.length + i + 1,
          originalDataUrl: dataUrl,
          processedDataUrl: processed.dataUrl,
          width: processed.width,
          height: processed.height,
          quad,
          rotation: 0,
          filter: defaultFilter,
          adjustments: { ...DEFAULT_ADJUSTMENTS },
          ocrText: '',
          annotations: [],
          createdAt: Date.now(),
        });
      }

      setCapturedPages((prev) => [...prev, ...added]);
    } finally {
      setIsProcessingShot(false);
    }
  };

  const removeCapturedPage = (id: string) => {
    setCapturedPages((prev) =>
      prev.filter((p) => p.id !== id).map((p, i) => ({ ...p, pageNumber: i + 1 }))
    );
  };

  const quadPolygonPoints = detectedQuad.map((p) => `${(p.x * 100).toFixed(2)},${(p.y * 100).toFixed(2)}`).join(' ');

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Document Scanner"
      className="fixed inset-0 z-50 bg-[#0B0B0D] text-white flex flex-col"
    >
      <canvas ref={analysisCanvasRef} className="hidden" />

      {/* Top Controls Bar */}
      <header className="flex items-center justify-between gap-2 px-3 sm:px-6 h-14 border-b border-white/10 bg-[#0B0B0D]/95 shrink-0">
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              stopCamera();
              onClose();
            }}
            aria-label="Close scanner"
            className="w-10 h-10 flex items-center justify-center rounded-full hover:bg-white/10 text-zinc-200 cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
          <span className="hidden sm:inline font-display text-sm font-semibold tracking-tight whitespace-nowrap">
            NOVA SCAN Camera
          </span>
        </div>

        {/* Source Switcher: Live Camera vs Desk Sample Studio */}
        <div className="flex items-center gap-0.5 p-1 rounded-full bg-white/[0.06] border border-white/10 shrink-0">
          <button
            type="button"
            onClick={() => void startCamera()}
            className={`px-2.5 sm:px-3 py-1 text-[11px] sm:text-xs font-medium rounded-full transition-colors whitespace-nowrap cursor-pointer ${
              sourceMode === 'camera' ? 'bg-[#D4471A] text-white' : 'text-zinc-400 hover:text-white'
            }`}
          >
            <span className="sm:hidden">Camera</span>
            <span className="hidden sm:inline">Live Camera</span>
          </button>
          <button
            type="button"
            onClick={() => {
              stopCamera();
              setSourceMode('studio');
            }}
            className={`px-2.5 sm:px-3 py-1 text-[11px] sm:text-xs font-medium rounded-full transition-colors whitespace-nowrap cursor-pointer ${
              sourceMode === 'studio' ? 'bg-[#D4471A] text-white' : 'text-zinc-400 hover:text-white'
            }`}
          >
            <span className="sm:hidden">Studio</span>
            <span className="hidden sm:inline">Desk Studio</span>
          </button>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => void toggleFlash()}
            aria-label={flashOn ? 'Turn flash off' : 'Turn flash on'}
            className={`w-9 h-9 flex items-center justify-center rounded-full transition-colors cursor-pointer ${
              flashOn ? 'bg-[#F2913D]/25 text-[#F2913D]' : 'text-zinc-300 hover:bg-white/10'
            }`}
          >
            <Flashlight className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setTimerSec((t) => (t === 0 ? 3 : t === 3 ? 5 : 0))}
            aria-label={`Capture timer ${timerSec === 0 ? 'off' : `${timerSec} seconds`}`}
            className="min-w-[36px] h-9 px-1.5 flex items-center justify-center gap-0.5 rounded-full text-zinc-300 hover:bg-white/10 text-xs font-mono cursor-pointer"
          >
            <Timer className="w-4 h-4" />
            {timerSec > 0 && <span>{timerSec}s</span>}
          </button>
          <button
            type="button"
            onClick={() => setAutoCapture((v) => !v)}
            className={`px-2.5 h-8 rounded-full text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
              autoCapture
                ? 'bg-[#D4471A]/25 text-[#F2913D] border border-[#D4471A]/50'
                : 'text-zinc-400 hover:bg-white/10 border border-white/10'
            }`}
          >
            {autoCapture ? 'Auto' : 'Manual'}
          </button>
        </div>
      </header>

      {/* Main Viewfinder Area */}
      <div className="flex-1 relative overflow-hidden flex flex-col items-center justify-center p-4 bg-[#0B0B0D]">
        {cameraError && (
          <div className="mb-3 px-3.5 py-2 rounded-xl bg-white/[0.06] border border-white/10 text-xs text-zinc-300 max-w-lg text-center">
            {cameraError}
          </div>
        )}

        {sourceMode === 'studio' && (
          <div className="mb-3 flex items-center gap-1.5">
            <span className="text-xs text-zinc-400">Sample Sheet:</span>
            {(['invoice', 'receipt', 'form'] as const).map((sample) => (
              <button
                key={sample}
                type="button"
                onClick={() => setStudioSample(sample)}
                className={`px-3 py-1 rounded-full text-xs font-medium capitalize transition-colors cursor-pointer ${
                  studioSample === sample
                    ? 'bg-white/15 text-white border border-white/20'
                    : 'text-zinc-400 hover:text-white'
                }`}
              >
                {sample}
              </button>
            ))}
          </div>
        )}

        {/* Viewfinder Frame */}
        <div
          data-testid="scanner-viewfinder"
          className="relative w-full max-w-[420px] aspect-[3/4] max-h-[56vh] rounded-3xl overflow-hidden border border-white/10 bg-black shadow-2xl"
        >
          {sourceMode === 'camera' ? (
            <video
              ref={videoRef}
              playsInline
              muted
              style={{ transform: `scale(${zoom})` }}
              className="w-full h-full object-cover transition-transform duration-150"
            />
          ) : (
            studioDataUrl && (
              <img
                src={studioDataUrl}
                alt="Desk camera preview"
                style={{ transform: `scale(${zoom})` }}
                className="w-full h-full object-cover transition-transform duration-150"
              />
            )
          )}

          {/* Real-Time Detected Document Quad Overlay */}
          <svg
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            className="absolute inset-0 w-full h-full pointer-events-none"
          >
            <polygon
              points={quadPolygonPoints}
              fill="rgba(212, 71, 26, 0.16)"
              stroke="#F2913D"
              strokeWidth="0.7"
              vectorEffect="non-scaling-stroke"
            />
            {detectedQuad.map((pt, i) => (
              <circle
                key={i}
                cx={pt.x * 100}
                cy={pt.y * 100}
                r="1.9"
                fill="#FFFFFF"
                stroke="#D4471A"
                strokeWidth="0.7"
              />
            ))}
          </svg>

          {/* Book Spread Center Spine Guide */}
          {scanMode === 'Book Split' && (
            <div className="absolute inset-y-0 left-1/2 -translate-x-1/2 w-0.5 border-l-2 border-dashed border-[#F2913D] pointer-events-none flex items-center justify-center">
              <span className="px-2 py-0.5 rounded-full bg-black/80 text-[10px] font-mono text-[#F2913D] whitespace-nowrap">
                Spine Split 50%
              </span>
            </div>
          )}

          {/* ID Card Two-Side Step Indicator */}
          {scanMode === 'ID Card' && (
            <div className="absolute bottom-3 inset-x-3 flex items-center justify-center pointer-events-none">
              <span className="px-3 py-1 rounded-full bg-black/80 text-[11px] font-semibold text-[#F2913D] border border-[#F2913D]/40">
                {pendingIdFront ? 'Step 2/2 · Capture BACK of ID' : 'Step 1/2 · Capture FRONT of ID'}
              </span>
            </div>
          )}

          {/* QR / Barcode Reticle & Result Overlay */}
          {scanMode === 'QR Code' && (
            <div className="absolute inset-0 flex flex-col items-center justify-between p-4 bg-black/35">
              <div className="mt-8 w-44 h-44 rounded-2xl border-2 border-[#F2913D] shadow-[0_0_0_9999px_rgba(0,0,0,0.28)]" />
              <div className="w-full space-y-2">
                {sourceMode === 'studio' && (
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={qrInputDraft}
                      onChange={(e) => setQrInputDraft(e.target.value)}
                      aria-label="Test QR or barcode payload"
                      className="flex-1 h-8 px-2.5 rounded-full bg-black/80 border border-white/20 text-[11px] text-white"
                    />
                    <button
                      type="button"
                      onClick={() => setQrResult(parseQrPayload(qrInputDraft))}
                      className="px-3 h-8 rounded-full bg-[#D4471A] text-white text-[11px] font-semibold cursor-pointer"
                    >
                      Decode
                    </button>
                  </div>
                )}
                {qrResult && (
                  <div className="p-3 rounded-2xl bg-[#111114]/95 border border-[#F2913D]/40 text-left space-y-1">
                    <div className="text-xs font-semibold text-[#F2913D]">{qrResult.title}</div>
                    <div className="text-[11px] text-zinc-200 break-all">{qrResult.details}</div>
                    {qrResult.safeActionUrl && (
                      <a
                        href={qrResult.safeActionUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-block mt-1 text-[11px] font-semibold text-white underline"
                      >
                        Open Safe Link
                      </a>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Countdown Overlay */}
          {countdown !== null && (
            <div className="absolute inset-0 bg-black/45 flex items-center justify-center">
              <span className="font-mono text-6xl font-bold text-white">{countdown}</span>
            </div>
          )}

          {/* Quality & Edge Detection Readout */}
          <div className="absolute top-3 inset-x-3 flex items-center justify-between gap-2 pointer-events-none">
            <div className="px-2.5 py-1 rounded-full bg-black/75 backdrop-blur-sm text-[11px] font-medium text-zinc-100">
              {quality.message}
            </div>
            <div className="px-2.5 py-1 rounded-full bg-black/75 backdrop-blur-sm text-[11px] font-mono tabular-nums text-[#F2913D]">
              {Math.round(quadConfidence * 100)}% edge
            </div>
          </div>

          {stabilityFrames > 0 && (
            <div className="absolute bottom-3 inset-x-3 h-1 rounded-full bg-white/15 overflow-hidden">
              <div
                className="h-full bg-[#F2913D] transition-all duration-150"
                style={{ width: `${Math.min(100, (stabilityFrames / 6) * 100)}%` }}
              />
            </div>
          )}
        </div>

        {/* Zoom & Live Quality Strip */}
        <div className="mt-3 flex flex-wrap items-center justify-center gap-3 sm:gap-4 text-xs text-zinc-400">
          <label className="inline-flex items-center gap-2">
            <ZoomIn className="w-3.5 h-3.5" />
            <span className="font-mono tabular-nums">{zoom.toFixed(1)}x</span>
            <input
              type="range"
              min="1"
              max="2.5"
              step="0.1"
              value={zoom}
              onChange={(e) => setZoom(Number(e.target.value))}
              aria-label="Camera zoom"
              className="w-24 accent-[#D4471A]"
            />
          </label>
          <span className="font-mono tabular-nums">Sharpness {quality.sharpnessScore}</span>
          <span className="font-mono tabular-nums">Light {quality.meanBrightness}</span>
          {sourceMode === 'camera' && (
            <button
              type="button"
              onClick={() => {
                setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'));
                void startCamera();
              }}
              className="inline-flex items-center gap-1 text-zinc-300 hover:text-white cursor-pointer"
            >
              <FlipHorizontal className="w-3.5 h-3.5" />
              Flip
            </button>
          )}
        </div>

        {limitNotice && (
          <div className="mt-2 text-xs text-[#F2913D] font-medium">{limitNotice}</div>
        )}
      </div>

      {/* Bottom Capture Dock */}
      <footer className="border-t border-white/10 bg-[#0B0B0D] px-4 pt-3 pb-5 shrink-0 space-y-3">
        {/* Scan Mode Strip */}
        <div className="flex items-center justify-start sm:justify-center gap-1.5 overflow-x-auto pb-1">
          {SCAN_MODES.map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => {
                setScanMode(m);
                if (m === 'Receipt') setStudioSample('receipt');
                else if (m === 'Form') setStudioSample('form');
                else setStudioSample('invoice');
              }}
              className={`px-3 py-1 rounded-full text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                scanMode === m
                  ? 'bg-[#D4471A] text-white'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              {m}
            </button>
          ))}
        </div>

        {/* Batch Thumbnails Strip (visible once 1+ pages captured) */}
        {capturedPages.length > 0 && (
          <div className="flex items-center gap-2 overflow-x-auto py-1 max-w-2xl mx-auto">
            {capturedPages.map((pg) => (
              <div
                key={pg.id}
                className="relative shrink-0 w-12 h-16 rounded-lg overflow-hidden border border-white/20 bg-zinc-900"
              >
                <img
                  src={pg.processedDataUrl}
                  alt={`Captured page ${pg.pageNumber}`}
                  className="w-full h-full object-cover"
                />
                <span className="absolute bottom-0.5 left-0.5 px-1 rounded bg-black/75 text-[10px] font-mono tabular-nums">
                  {pg.pageNumber}
                </span>
                <button
                  type="button"
                  onClick={() => removeCapturedPage(pg.id)}
                  aria-label={`Delete captured page ${pg.pageNumber}`}
                  className="absolute top-0.5 right-0.5 w-4 h-4 rounded-full bg-black/75 text-zinc-200 hover:text-red-400 flex items-center justify-center cursor-pointer"
                >
                  <Trash2 className="w-2.5 h-2.5" />
                </button>
              </div>
            ))}
            <button
              type="button"
              onClick={() => setCapturedPages([])}
              className="shrink-0 px-2.5 py-1.5 rounded-full text-xs text-zinc-400 hover:text-white inline-flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Retake all
            </button>
          </div>
        )}

        {/* Shutter Row */}
        <div className="max-w-lg mx-auto flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="min-w-[84px] min-h-[44px] px-3 py-2 rounded-full bg-white/[0.08] hover:bg-white/[0.14] border border-white/10 text-xs font-medium text-zinc-100 inline-flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <ImagePlus className="w-4 h-4" />
            Import
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) {
                void handleGalleryImport(e.target.files);
                e.target.value = '';
              }
            }}
          />

          {/* Primary Shutter Trigger */}
          <button
            type="button"
            onClick={handleShutterClick}
            disabled={isProcessingShot}
            aria-label="Capture document page"
            className="w-16 h-16 rounded-full border-4 border-[#F2913D] p-1 flex items-center justify-center hover:scale-[1.03] active:scale-95 transition-transform disabled:opacity-50 cursor-pointer shrink-0"
          >
            <span className="w-full h-full rounded-full bg-white flex items-center justify-center text-[#0B0B0D]">
              {isProcessingShot ? (
                <RefreshCw className="w-5 h-5 animate-spin" />
              ) : (
                <Camera className="w-6 h-6" />
              )}
            </span>
          </button>

          <button
            type="button"
            disabled={capturedPages.length === 0}
            onClick={() => {
              stopCamera();
              onCompleteCapture(capturedPages, scanMode);
            }}
            className="min-w-[104px] min-h-[44px] px-4 py-2 rounded-full bg-[#D4471A] hover:bg-[#B83912] disabled:bg-white/[0.08] disabled:text-zinc-500 text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            {capturedPages.length > 0 ? (
              <>
                <Check className="w-4 h-4" />
                Review ({capturedPages.length})
              </>
            ) : (
              <>
                <ScanLine className="w-4 h-4" />
                0 Pages
              </>
            )}
          </button>
        </div>
      </footer>
    </div>
  );
};
