import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Check,
  Flashlight,
  FlipHorizontal,
  Focus,
  ImagePlus,
  Layers,
  Lock,
  RefreshCw,
  RotateCcw,
  ScanLine,
  ShieldCheck,
  Sparkles,
  Sun,
  Timer,
  Trash2,
  Unlock,
  X,
  ZoomIn,
} from 'lucide-react';
import {
  DEFAULT_ADJUSTMENTS,
  type CaptureQualityMetrics,
  type FilterPreset,
  type ImageAdjustments,
  type QuadPoints,
  type ScanPage,
} from '../types/document';
import {
  assessCaptureQuality,
  buildCurvedQuadSvgPath,
  computeQuadStability,
  detectDocumentQuadFromRgba,
  FULL_FRAME_QUAD,
  getDefaultEdgeCurves,
  hasCurvedEdges,
  IDENTITY_QUAD,
} from '../vision/perspective';
import { imageDataToGrayscale, processPageNonDestructive } from '../vision/imageProcessor';
import { capImageDataUrlToArchivalDpi } from '../storage/documentDb';
import { composeTwoSideIdSheet, splitBookSpreadImage } from '../vision/idAndBookLayout';
import { detectBarcodesInElement, parseQrPayload, type ParsedQrPayload } from '../vision/qrScanner';
import { QuadSmoother } from '../vision/quadSmoother';
import {
  clearBatchDraftPages,
  loadBatchDraftPages,
  saveBatchDraftPages,
} from '../storage/batchDraftStore';
import {
  getDeskCameraSampleOcrText,
  renderDeskCameraSampleCanvas,
  type DeskStudioSampleVariant,
} from '../storage/seedDocuments';
import {
  computeLiveOpticalMeter,
  detectAutoOrientation,
  type LiveOpticalMeterMetrics,
} from '../vision/opticalRecovery';
import {
  detectMultipleReceiptsFromRgba,
  detectReceiptsInDataUrl,
  extractSplitReceiptPages,
  renderMultiReceiptTableDemoDataUrl,
  type DetectedReceiptRegion,
} from '../vision/multiReceiptSplit';
import {
  renderLongReceiptDemoFrames,
  stitchReceiptDataUrls,
} from '../vision/receiptStitcher';
import { MagnifierLoupe } from './MagnifierLoupe';

interface CameraScannerModalProps {
  initialMode?: string;
  defaultFilter: FilterPreset;
  autoCaptureDefault: boolean;
  batchPageLimit: number;
  onClose: () => void;
  onCompleteCapture: (pages: ScanPage[], mode: string) => void;
}

const SCAN_MODES = [
  'Document',
  'Receipt',
  'Multi-Receipt',
  'Long Receipt',
  'Whiteboard',
  'ID Card',
  'Book Split',
  'QR Code',
  'Form',
  'Business Card',
] as const;
const CORNER_LABELS = ['TL Corner', 'TR Corner', 'BR Corner', 'BL Corner'] as const;
const EDGE_LABELS = ['Top Curve', 'Right Curve', 'Bottom Curve', 'Left Curve'] as const;

export const CameraScannerModal: React.FC<CameraScannerModalProps> = ({
  initialMode = 'Document',
  defaultFilter,
  autoCaptureDefault,
  batchPageLimit,
  onClose,
  onCompleteCapture,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const studioImgRef = useRef<HTMLImageElement>(null);
  const viewfinderRef = useRef<HTMLDivElement>(null);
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
  const [studioSample, setStudioSample] = useState<DeskStudioSampleVariant>(
    initialMode === 'Receipt' ? 'receipt' : initialMode === 'Form' ? 'form' : 'invoice'
  );
  const [studioDataUrl, setStudioDataUrl] = useState<string>('');

  const [detectedQuad, setDetectedQuad] = useState<QuadPoints>(FULL_FRAME_QUAD);
  const [detectedEdgeCurves, setDetectedEdgeCurves] = useState<QuadPoints>(() =>
    getDefaultEdgeCurves(FULL_FRAME_QUAD)
  );
  const [isManualQuadLocked, setIsManualQuadLocked] = useState(false);
  const [activeDragHandle, setActiveDragHandle] = useState<{
    kind: 'corner' | 'edge';
    index: 0 | 1 | 2 | 3;
  } | null>(null);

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
  const [opticalMeter, setOpticalMeter] = useState<LiveOpticalMeterMetrics>({
    focusScore: 84,
    focusLabel: 'Razor Sharp',
    exposureScore: 92,
    exposureEv: 0.1,
    exposureLabel: 'Balanced',
    glareRatio: 0.01,
    clippedHighlightRatio: 0.01,
    crushedShadowRatio: 0.01,
    overallReady: true,
    warningMessage: null,
  });
  const [detectedMultiReceipts, setDetectedMultiReceipts] = useState<DetectedReceiptRegion[]>([]);
  const [longReceiptDemoFrames, setLongReceiptDemoFrames] = useState<string[]>([]);
  const [longReceiptStep, setLongReceiptStep] = useState(0);

  const [capturedPages, setCapturedPages] = useState<ScanPage[]>([]);
  const [isProcessingShot, setIsProcessingShot] = useState(false);
  const [limitNotice, setLimitNotice] = useState<string | null>(null);
  const [pendingIdFront, setPendingIdFront] = useState<string | null>(null);
  const [qrResult, setQrResult] = useState<ParsedQrPayload | null>(null);
  const [qrInputDraft, setQrInputDraft] = useState<string>('https://novascan.app/docs');
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [blurGuardEnabled, setBlurGuardEnabled] = useState<boolean>(true);
  const [pendingSoftShot, setPendingSoftShot] = useState<{ focusScore: number } | null>(null);
  const [tapFocusPoint, setTapFocusPoint] = useState<{ xPct: number; yPct: number } | null>(null);

  const prevQuadRef = useRef<QuadPoints | null>(null);
  const quadSmootherRef = useRef<QuadSmoother>(new QuadSmoother(0.34, 0.16));
  const curveSmootherRef = useRef<QuadSmoother>(new QuadSmoother(0.34, 0.16));
  const draftHydratedRef = useRef(false);
  const tapFocusTimerRef = useRef<number | null>(null);

  // Crash-safe batch draft recovery on mount
  useEffect(() => {
    if (draftHydratedRef.current) return;
    draftHydratedRef.current = true;
    const recovered = loadBatchDraftPages();
    if (recovered.length > 0) {
      const restoredPages: ScanPage[] = recovered.map((d, idx) => ({
        id: d.id,
        pageNumber: idx + 1,
        originalDataUrl: d.originalDataUrl,
        processedDataUrl: d.originalDataUrl,
        width: 1120,
        height: 1480,
        quad: d.quad,
        edgeCurves: getDefaultEdgeCurves(d.quad),
        rotation: 0,
        filter: defaultFilter,
        adjustments: { ...DEFAULT_ADJUSTMENTS },
        ocrText: '',
        annotations: [],
        createdAt: d.capturedAt,
      }));
      setCapturedPages(restoredPages);
      setLimitNotice(`Recovered ${restoredPages.length} unsaved batch scan page(s) from last session.`);
    }
  }, [defaultFilter]);

  // Persist captured batch pages incrementally page-by-page for crash recovery
  useEffect(() => {
    if (!draftHydratedRef.current) return;
    saveBatchDraftPages(
      capturedPages.map((p) => ({
        id: p.id,
        originalDataUrl: p.processedDataUrl || p.originalDataUrl,
        quad: p.quad,
        capturedAt: p.createdAt,
      }))
    );
  }, [capturedPages]);

  // Render Studio desk sample when in Studio mode (adapts to Multi-Receipt & Long Receipt modes)
  useEffect(() => {
    let sample = '';
    if (scanMode === 'Multi-Receipt') {
      sample = renderMultiReceiptTableDemoDataUrl();
    } else if (scanMode === 'Long Receipt') {
      const frames =
        longReceiptDemoFrames.length > 0 ? longReceiptDemoFrames : renderLongReceiptDemoFrames();
      if (longReceiptDemoFrames.length === 0) {
        setLongReceiptDemoFrames(frames);
      }
      sample = frames[longReceiptStep % frames.length] ?? renderDeskCameraSampleCanvas('receipt');
    } else {
      sample = renderDeskCameraSampleCanvas(studioSample);
    }

    setStudioDataUrl(sample);
    quadSmootherRef.current.reset();
    curveSmootherRef.current.reset();
    setIsManualQuadLocked(false);

    // Run real Sobel edge + curved mid-edge contour detection + Live Focus & Exposure meter
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      const w = 220;
      const h = Math.round((img.height / img.width) * w);
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, w, h);
      const id = ctx.getImageData(0, 0, w, h);
      const gray = imageDataToGrayscale(id.data, w, h);
      const det = detectDocumentQuadFromRgba(id.data, w, h);
      const smoothed = quadSmootherRef.current.update(det.quad);
      const smoothedCurves = curveSmootherRef.current.update(det.edgeCurves);
      const qual = assessCaptureQuality(gray, w, h);
      const meter = computeLiveOpticalMeter(id.data, w, h, smoothed);
      setDetectedQuad(smoothed);
      setDetectedEdgeCurves(smoothedCurves);
      setQuadConfidence(det.confidence);
      setQuality(qual);
      setOpticalMeter(meter);
      if (scanMode === 'Multi-Receipt') {
        setDetectedMultiReceipts(detectMultipleReceiptsFromRgba(id.data, w, h));
      } else {
        setDetectedMultiReceipts([]);
      }
      c.width = 0;
      c.height = 0;
    };
    img.src = sample;
  }, [longReceiptDemoFrames, longReceiptStep, scanMode, studioSample]);

  // Pointer drag handler for pre-capture 8-handle manual edge & curve correction
  useEffect(() => {
    if (!activeDragHandle) return;

    const handlePointerMove = (e: PointerEvent) => {
      if (!viewfinderRef.current) return;
      const rect = viewfinderRef.current.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const x = Math.max(0.02, Math.min(0.98, (e.clientX - rect.left) / rect.width));
      const y = Math.max(0.02, Math.min(0.98, (e.clientY - rect.top) / rect.height));

      if (activeDragHandle.kind === 'corner') {
        const idx = activeDragHandle.index;
        setDetectedQuad((prevQuad) => {
          const oldCorner = prevQuad[idx];
          const nextQuad = prevQuad.map((p, i) => (i === idx ? { x, y } : p)) as QuadPoints;
          // Shift adjacent mid-edge control nodes proportionally so curves stay smooth when corners move
          setDetectedEdgeCurves((prevCurves) => {
            const dx = (x - oldCorner.x) * 0.5;
            const dy = (y - oldCorner.y) * 0.5;
            const prevEdgeIdx = (idx + 3) % 4;
            const nextEdgeIdx = idx;
            return prevCurves.map((c, eIdx) => {
              if (eIdx === prevEdgeIdx || eIdx === nextEdgeIdx) {
                return {
                  x: Math.max(0.02, Math.min(0.98, c.x + dx)),
                  y: Math.max(0.02, Math.min(0.98, c.y + dy)),
                };
              }
              return c;
            }) as QuadPoints;
          });
          return nextQuad;
        });
      } else {
        const idx = activeDragHandle.index;
        setDetectedEdgeCurves((prevCurves) =>
          prevCurves.map((p, i) => (i === idx ? { x, y } : p)) as QuadPoints
        );
      }
    };

    const handlePointerUp = () => {
      setActiveDragHandle(null);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };
  }, [activeDragHandle]);

  const handleResumeAutoCrop = () => {
    setIsManualQuadLocked(false);
    setStabilityFrames(0);
    setDetectedEdgeCurves(getDefaultEdgeCurves(detectedQuad));
  };

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  }, []);

  const startCamera = useCallback(
    async (silentFallback = false, preferredDeviceId?: string) => {
      stopCamera();
      setCameraError(null);
      if (!navigator.mediaDevices?.getUserMedia) {
        if (!silentFallback) {
          setCameraError('Live camera API unavailable in this browser. Using Desk Sample Studio.');
        }
        setSourceMode('studio');
        return;
      }
      const targetDeviceId = preferredDeviceId ?? (selectedDeviceId || undefined);
      const baseVideoConstraints: MediaTrackConstraints = targetDeviceId
        ? {
            deviceId: { exact: targetDeviceId },
            width: { ideal: 2560 },
            height: { ideal: 1920 },
          }
        : {
            facingMode,
            width: { ideal: 2560 },
            height: { ideal: 1920 },
          };
      try {
        let stream: MediaStream;
        try {
          // Prefer high-resolution sensor stream + continuous hardware autofocus on phones
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              ...baseVideoConstraints,
              advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet],
            },
            audio: false,
          });
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({
            video: targetDeviceId
              ? { deviceId: { exact: targetDeviceId }, width: { ideal: 1920 }, height: { ideal: 1080 } }
              : { facingMode, width: { ideal: 1920 }, height: { ideal: 1080 } },
            audio: false,
          });
        }
        streamRef.current = stream;
        const activeDeviceId = stream.getVideoTracks()[0]?.getSettings?.().deviceId;
        if (activeDeviceId) {
          setSelectedDeviceId(activeDeviceId);
        }
        if (navigator.mediaDevices?.enumerateDevices) {
          try {
            const all = await navigator.mediaDevices.enumerateDevices();
            const cams = all.filter((d) => d.kind === 'videoinput');
            setVideoDevices(cams);
          } catch {
            // Device enumeration optional
          }
        }
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
        setSourceMode('camera');
      } catch {
        if (!silentFallback) {
          setCameraError('Camera permission declined or no webcam found. Switched to Desk Sample Studio.');
        }
        setSourceMode('studio');
      }
    },
    [facingMode, selectedDeviceId, stopCamera]
  );

  // Clean up tap-to-focus timer on unmount
  useEffect(() => {
    return () => {
      if (tapFocusTimerRef.current !== null) {
        window.clearTimeout(tapFocusTimerRef.current);
      }
    };
  }, []);

  // Hardware Tap-to-Focus inside live camera viewfinder
  const handleViewfinderTapFocus = async (e: React.MouseEvent<HTMLDivElement>) => {
    if (sourceMode !== 'camera' || activeDragHandle) return;
    if ((e.target as HTMLElement).closest('button, input, select')) return;
    if (!viewfinderRef.current) return;
    const rect = viewfinderRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = Math.max(0.05, Math.min(0.95, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0.05, Math.min(0.95, (e.clientY - rect.top) / rect.height));
    setTapFocusPoint({ xPct: nx * 100, yPct: ny * 100 });
    if (tapFocusTimerRef.current !== null) {
      window.clearTimeout(tapFocusTimerRef.current);
    }
    tapFocusTimerRef.current = window.setTimeout(() => {
      setTapFocusPoint(null);
    }, 1200);

    const track = streamRef.current?.getVideoTracks()[0];
    if (track) {
      try {
        await track.applyConstraints({
          advanced: [
            {
              focusMode: 'single-shot',
              pointsOfInterest: [{ x: nx, y: ny }],
            } as unknown as MediaTrackConstraintSet,
          ],
        });
      } catch {
        // Fallback smoothly when browser doesn't expose pointsOfInterest
      }
    }
  };

  // Auto-open live camera on touch/mobile devices when real camera hardware is detected
  useEffect(() => {
    let active = true;
    const isLikelyMobile =
      typeof window !== 'undefined' &&
      (window.matchMedia?.('(pointer: coarse)').matches || /Android|iPhone|iPad/i.test(navigator.userAgent));
    if (isLikelyMobile && navigator.mediaDevices?.enumerateDevices) {
      void navigator.mediaDevices.enumerateDevices().then((devices) => {
        if (!active) return;
        const hasCamera = devices.some((d) => d.kind === 'videoinput');
        if (hasCamera) {
          void startCamera(true);
        }
      });
    }
    return () => {
      active = false;
      stopCamera();
    };
  }, [startCamera, stopCamera]);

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
        // Prefer full-sensor hardware ImageCapture.takePhoto() when zoom == 1 for sharp 8-12MP stills
        const track = streamRef.current?.getVideoTracks()[0];
        const ImageCaptureCtor = (
          window as unknown as { ImageCapture?: new (t: MediaStreamTrack) => { takePhoto: () => Promise<Blob> } }
        ).ImageCapture;
        let capturedViaPhotoApi = false;

        if (track && ImageCaptureCtor && zoom <= 1.01) {
          try {
            const ic = new ImageCaptureCtor(track);
            const photoBlob = await ic.takePhoto();
            const rawUrl = await new Promise<string>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(String(reader.result || ''));
              reader.onerror = reject;
              reader.readAsDataURL(photoBlob);
            });
            const capped = await capImageDataUrlToArchivalDpi(rawUrl);
            fullResDataUrl = capped.dataUrl;
            capturedViaPhotoApi = true;
          } catch {
            // Fall back cleanly to video-frame capture
          }
        }

        if (!capturedViaPhotoApi) {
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
            c.width = 0;
            c.height = 0;
          }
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
          ? 'whiteboard'
          : scanMode === 'Receipt' || scanMode === 'Multi-Receipt' || scanMode === 'Long Receipt'
          ? 'thermal_receipt'
          : scanMode === 'Business Card' || scanMode === 'ID Card'
          ? 'color'
          : defaultFilter;

      // Multi-Receipt Auto-Split Mode: detect 2-8 receipts in one shot and extract each into its own page
      if (scanMode === 'Multi-Receipt') {
        const regions = await detectReceiptsInDataUrl(fullResDataUrl);
        if (regions.length > 0) {
          const splitPages = await extractSplitReceiptPages(fullResDataUrl, regions, filterToApply);
          const nowTs = Date.now();
          const newReceiptPages: ScanPage[] = splitPages
            .slice(0, Math.max(1, batchPageLimit - capturedPages.length))
            .map((sp, idx) => ({
              ...sp,
              id: `page-${nowTs}-mr-${idx}`,
              pageNumber: capturedPages.length + idx + 1,
              createdAt: nowTs + idx,
            }));
          setCapturedPages((prev) => [...prev, ...newReceiptPages]);
          setLimitNotice(`Auto-split ${newReceiptPages.length} separate receipts from 1 photo.`);
          return;
        }
      }

      // Auto-trigger 3-Stage HD De-Blur Restoration when capture sharpness is below 48
      const autoTriggerHdDeblur = quality.sharpnessScore < 48;
      const captureAdjustments: ImageAdjustments = autoTriggerHdDeblur
        ? {
            ...DEFAULT_ADJUSTMENTS,
            sharpness: 45,
            deblurStrength: 65,
            deblurPreset: 'hd_deblur',
          }
        : { ...DEFAULT_ADJUSTMENTS };

      const processed = await processPageNonDestructive(fullResDataUrl, {
        quad: scanMode === 'Long Receipt' ? IDENTITY_QUAD : detectedQuad,
        edgeCurves:
          scanMode === 'Long Receipt' ? getDefaultEdgeCurves(IDENTITY_QUAD) : detectedEdgeCurves,
        rotation: 0,
        filter: scanMode === 'Long Receipt' ? 'original' : filterToApply,
        adjustments: captureAdjustments,
        maxDim: 1500,
      });

      const instantOcrText =
        sourceMode === 'studio' ? getDeskCameraSampleOcrText(studioSample) : '';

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
          edgeCurves: getDefaultEdgeCurves(FULL_FRAME_QUAD),
          rotation: 0,
          filter: 'original',
          adjustments: captureAdjustments,
          ocrText: instantOcrText || 'TWO-SIDE ID VERIFICATION SHEET\nFront & Back Aligned on A4',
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
          edgeCurves: getDefaultEdgeCurves(FULL_FRAME_QUAD),
          rotation: 0,
          filter: filterToApply,
          adjustments: captureAdjustments,
          ocrText: instantOcrText ? `${instantOcrText}\n(Left Spread Page)` : '',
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
          edgeCurves: getDefaultEdgeCurves(FULL_FRAME_QUAD),
          rotation: 0,
          filter: filterToApply,
          adjustments: captureAdjustments,
          ocrText: instantOcrText ? `${instantOcrText}\n(Right Spread Page)` : '',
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
        edgeCurves: detectedEdgeCurves,
        rotation: 0,
        filter: filterToApply,
        adjustments: captureAdjustments,
        ocrText: instantOcrText,
        annotations: [],
        createdAt: Date.now(),
      };

      setCapturedPages((prev) => [...prev, newPage]);
      setStabilityFrames(0);
      if (scanMode === 'Long Receipt') {
        if (sourceMode === 'studio') {
          setLongReceiptStep((s) => s + 1);
        }
        setLimitNotice(
          `Captured overlap frame ${capturedPages.length + 1}. Capture 2+ overlapping sections, then tap "Stitch Panorama".`
        );
      } else if (autoTriggerHdDeblur) {
        setLimitNotice('Low sharpness (<48) detected — auto-applied 3-Stage HD De-Blur Restoration.');
      } else if (hasCurvedEdges(detectedQuad, detectedEdgeCurves)) {
        setLimitNotice('Curved page borders unwrapped via 16×16 Coons-Patch Mesh Dewarp.');
      }
    } finally {
      setIsProcessingShot(false);
    }
  }, [
    batchPageLimit,
    capturedPages.length,
    defaultFilter,
    detectedEdgeCurves,
    detectedQuad,
    isProcessingShot,
    pendingIdFront,
    qrInputDraft,
    quality.sharpnessScore,
    scanMode,
    sourceMode,
    studioDataUrl,
    studioSample,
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

      const det = detectDocumentQuadFromRgba(id.data, w, h);
      const qual = assessCaptureQuality(gray, w, h);
      const meter = computeLiveOpticalMeter(id.data, w, h, det.quad);
      setQuadConfidence(det.confidence);
      setQuality(qual);
      setOpticalMeter(meter);
      if (scanMode === 'Multi-Receipt') {
        setDetectedMultiReceipts(detectMultipleReceiptsFromRgba(id.data, w, h));
      } else if (detectedMultiReceipts.length > 0) {
        setDetectedMultiReceipts([]);
      }

      // Only update frame corners/curves and auto-capture countdown when user hasn't manually locked handles
      if (!isManualQuadLocked && !activeDragHandle) {
        const smoothed = quadSmootherRef.current.update(det.quad);
        const smoothedCurves = curveSmootherRef.current.update(det.edgeCurves);
        const stability = computeQuadStability(prevQuadRef.current, smoothed);
        prevQuadRef.current = smoothed;

        setDetectedQuad(smoothed);
        setDetectedEdgeCurves(smoothedCurves);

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
      } else {
        setStabilityFrames(0);
      }
    }, 280);

    return () => window.clearInterval(interval);
  }, [
    activeDragHandle,
    autoCapture,
    captureCurrentFrame,
    detectedMultiReceipts.length,
    isManualQuadLocked,
    scanMode,
    sourceMode,
  ]);

  const handleStitchLongReceipt = async () => {
    if (capturedPages.length < 2 || isProcessingShot) return;
    setIsProcessingShot(true);
    setLimitNotice(null);
    try {
      const frames = capturedPages.map((p) => p.processedDataUrl || p.originalDataUrl);
      const stitched = await stitchReceiptDataUrls(frames);
      const enhanced = await processPageNonDestructive(stitched.dataUrl, {
        quad: IDENTITY_QUAD,
        edgeCurves: getDefaultEdgeCurves(IDENTITY_QUAD),
        rotation: 0,
        filter: 'thermal_receipt',
        adjustments: { ...DEFAULT_ADJUSTMENTS },
        maxDim: 2400,
      });
      const stitchedPage: ScanPage = {
        id: `page-${Date.now()}-stitched`,
        pageNumber: 1,
        originalDataUrl: stitched.dataUrl,
        processedDataUrl: enhanced.dataUrl,
        width: enhanced.width,
        height: enhanced.height,
        quad: IDENTITY_QUAD,
        edgeCurves: getDefaultEdgeCurves(IDENTITY_QUAD),
        rotation: 0,
        filter: 'thermal_receipt',
        adjustments: { ...DEFAULT_ADJUSTMENTS },
        ocrText: '',
        annotations: [],
        createdAt: Date.now(),
      };
      setCapturedPages([stitchedPage]);
      const avgConf = Math.round(
        (stitched.seams.reduce((acc, s) => acc + s.confidence, 0) /
          Math.max(1, stitched.seams.length)) *
          100
      );
      setLimitNotice(
        `Stitched ${frames.length} overlapping frames into 1 seamless receipt (${stitched.width}×${stitched.height}px, ${avgConf}% seam match).`
      );
    } catch {
      setLimitNotice('Unable to align frames — ensure ~25–35% vertical text overlap between shots.');
    } finally {
      setIsProcessingShot(false);
    }
  };

  const handleShutterClick = () => {
    if (
      blurGuardEnabled &&
      scanMode !== 'QR Code' &&
      opticalMeter.focusScore < 45 &&
      !pendingSoftShot
    ) {
      setPendingSoftShot({ focusScore: opticalMeter.focusScore });
      return;
    }
    setPendingSoftShot(null);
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
        const rawDataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
        const dataUrl = (await capImageDataUrlToArchivalDpi(rawDataUrl)).dataUrl;

        // Auto-detect edges on imported photo using chroma-aware RGBA detector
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
        let edgeCurves = getDefaultEdgeCurves(FULL_FRAME_QUAD);
        let autoDeblur = false;
        let autoRotation: 0 | 90 | 180 | 270 = 0;
        if (ctx) {
          ctx.drawImage(img, 0, 0, aw, ah);
          const rgba = ctx.getImageData(0, 0, aw, ah).data;
          const gray = imageDataToGrayscale(rgba, aw, ah);
          const det = detectDocumentQuadFromRgba(rgba, aw, ah);
          const qual = assessCaptureQuality(gray, aw, ah);
          const orient = detectAutoOrientation(rgba, aw, ah);
          if (det.confidence > 0.5) {
            quad = det.quad;
            edgeCurves = det.edgeCurves;
          }
          if (qual.sharpnessScore < 48) {
            autoDeblur = true;
          }
          if (orient.rotationDelta !== 0 && orient.confidence >= 0.65) {
            autoRotation = orient.rotationDelta;
          }
        }
        c.width = 0;
        c.height = 0;

        const adjustments: ImageAdjustments = autoDeblur
          ? { ...DEFAULT_ADJUSTMENTS, sharpness: 45, deblurStrength: 65, deblurPreset: 'hd_deblur' }
          : { ...DEFAULT_ADJUSTMENTS };

        const processed = await processPageNonDestructive(dataUrl, {
          quad,
          edgeCurves,
          rotation: autoRotation,
          filter: defaultFilter,
          adjustments,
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
          edgeCurves,
          rotation: autoRotation,
          filter: defaultFilter,
          adjustments,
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

  const isHighConfidenceLock = quadConfidence >= 0.65;
  const isCurvedBorderActive = hasCurvedEdges(detectedQuad, detectedEdgeCurves);
  const curvedSvgPath = buildCurvedQuadSvgPath(detectedQuad, detectedEdgeCurves, 100, 100);
  const activeLoupePoint =
    activeDragHandle === null
      ? null
      : activeDragHandle.kind === 'corner'
      ? detectedQuad[activeDragHandle.index]
      : detectedEdgeCurves[activeDragHandle.index];
  const activeLoupeLabel =
    activeDragHandle === null
      ? ''
      : activeDragHandle.kind === 'corner'
      ? CORNER_LABELS[activeDragHandle.index]
      : EDGE_LABELS[activeDragHandle.index];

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
            data-testid="blur-guard-toggle"
            onClick={() => setBlurGuardEnabled((v) => !v)}
            title="Warn before saving blurry or out-of-focus shots"
            className={`px-2.5 h-8 rounded-full text-[11px] font-medium transition-colors whitespace-nowrap inline-flex items-center gap-1 cursor-pointer ${
              blurGuardEnabled
                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/50'
                : 'text-zinc-400 hover:bg-white/10 border border-white/10'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden md:inline">Blur Guard</span>
          </button>
          <button
            type="button"
            onClick={() => setAutoCapture((v) => !v)}
            className={`px-2.5 h-8 rounded-full text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
              autoCapture
                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/50'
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
          <div className="mb-2.5 flex flex-wrap items-center justify-center gap-1.5">
            <span className="text-xs text-zinc-400">Sample Sheet:</span>
            {(['invoice', 'receipt', 'form', 'contract', 'notes'] as const).map((sample) => (
              <button
                key={sample}
                type="button"
                onClick={() => setStudioSample(sample)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium capitalize transition-colors cursor-pointer ${
                  studioSample === sample
                    ? 'bg-white/15 text-white border border-white/25'
                    : 'text-zinc-400 hover:text-white'
                }`}
              >
                {sample}
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                setIsManualQuadLocked(true);
                const defaults = getDefaultEdgeCurves(detectedQuad);
                setDetectedEdgeCurves([
                  { x: defaults[0].x, y: Math.max(0.03, defaults[0].y - 0.045) },
                  { x: Math.min(0.97, defaults[1].x + 0.025), y: defaults[1].y },
                  { x: defaults[2].x, y: Math.max(0.05, defaults[2].y - 0.04) },
                  { x: Math.max(0.03, defaults[3].x - 0.02), y: defaults[3].y },
                ]);
              }}
              className="ml-1 px-2.5 py-1 rounded-md text-[11px] font-medium bg-emerald-500/15 text-emerald-300 border border-emerald-500/35 hover:bg-emerald-500/25 transition-colors cursor-pointer inline-flex items-center gap-1"
            >
              <Sparkles className="w-3 h-3" />
              Test Curved Border
            </button>
          </div>
        )}

        {/* Viewfinder Frame */}
        <div
          ref={viewfinderRef}
          data-testid="scanner-viewfinder"
          onClick={(e) => void handleViewfinderTapFocus(e)}
          className={`relative w-full max-h-[55vh] rounded-2xl overflow-hidden border border-white/15 bg-black shadow-2xl select-none touch-none ${
            scanMode === 'Multi-Receipt'
              ? 'max-w-[560px] aspect-[3/2]'
              : 'max-w-[420px] aspect-[3/4]'
          }`}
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
                ref={studioImgRef}
                src={studioDataUrl}
                alt="Desk camera preview"
                style={{ transform: `scale(${zoom})` }}
                className={`w-full h-full transition-transform duration-150 ${
                  scanMode === 'Multi-Receipt' ? 'object-fill' : 'object-cover'
                }`}
              />
            )
          )}

          {/* Real-Time Auto-Crop Animated Edge Glow & 8-Node Quadratic Bezier Boundary (or Multi-Receipt Quads) */}
          {scanMode === 'Multi-Receipt' && detectedMultiReceipts.length > 0 ? (
            <>
              <svg
                viewBox="0 0 100 100"
                preserveAspectRatio="none"
                className="absolute inset-0 w-full h-full pointer-events-none"
              >
                {detectedMultiReceipts.map((reg) => {
                  const pts = reg.quad.map((p) => `${(p.x * 100).toFixed(2)},${(p.y * 100).toFixed(2)}`).join(' ');
                  return (
                    <polygon
                      key={reg.id}
                      points={pts}
                      fill="rgba(16, 185, 129, 0.16)"
                      stroke="#10B981"
                      strokeWidth="2"
                      vectorEffect="non-scaling-stroke"
                    />
                  );
                })}
              </svg>
              {detectedMultiReceipts.map((reg, idx) => {
                const cx = (reg.quad[0].x + reg.quad[2].x) * 50;
                const cy = (reg.quad[0].y + reg.quad[2].y) * 50;
                return (
                  <span
                    key={`${reg.id}-cam-badge`}
                    style={{ left: `${cx}%`, top: `${cy}%` }}
                    className="absolute -translate-x-1/2 -translate-y-1/2 w-7 h-7 rounded-full bg-[#0B0B0D]/90 border-2 border-emerald-400 text-white text-xs font-mono font-bold flex items-center justify-center shadow-lg pointer-events-none"
                  >
                    {idx + 1}
                  </span>
                );
              })}
            </>
          ) : (
            scanMode !== 'QR Code' && (
              <svg
                viewBox="0 0 100 100"
                preserveAspectRatio="none"
                className="absolute inset-0 w-full h-full pointer-events-none"
              >
                {/* Outer Animated Confidence Glow Halo */}
                <path
                  d={curvedSvgPath}
                  fill="none"
                  stroke={isHighConfidenceLock ? '#34D399' : '#F49342'}
                  strokeWidth="2.6"
                  strokeOpacity="0.45"
                  vectorEffect="non-scaling-stroke"
                />
                {/* Crisp Primary Bezier Document Boundary */}
                <path
                  d={curvedSvgPath}
                  fill={
                    isHighConfidenceLock
                      ? 'rgba(16, 185, 129, 0.14)'
                      : 'rgba(224, 83, 30, 0.14)'
                  }
                  stroke={isHighConfidenceLock ? '#10B981' : '#E0531E'}
                  strokeWidth="0.95"
                  vectorEffect="non-scaling-stroke"
                />
                {/* Internal 4x4 Coons-Patch Dewarp Grid Preview when curved edges are active */}
                {isCurvedBorderActive && (
                  <g stroke={isHighConfidenceLock ? '#34D399' : '#F2913D'} strokeOpacity="0.28" strokeWidth="0.35" strokeDasharray="1.5 1.5">
                    <line
                      x1={detectedEdgeCurves[0].x * 100}
                      y1={detectedEdgeCurves[0].y * 100}
                      x2={detectedEdgeCurves[2].x * 100}
                      y2={detectedEdgeCurves[2].y * 100}
                    />
                    <line
                      x1={detectedEdgeCurves[3].x * 100}
                      y1={detectedEdgeCurves[3].y * 100}
                      x2={detectedEdgeCurves[1].x * 100}
                      y2={detectedEdgeCurves[1].y * 100}
                    />
                  </g>
                )}
              </svg>
            )
          )}

          {/* Pre-Capture 8-Handle Interactive Edge-Correction Drag Interface (4 Corners + 4 Curved Mid-Edges) */}
          {scanMode !== 'QR Code' && scanMode !== 'Multi-Receipt' && (
            <>
              {/* 4 Corner Handles */}
              {detectedQuad.map((pt, i) => (
                <button
                  key={`corner-${i}`}
                  type="button"
                  data-testid={`pre-capture-corner-${i}`}
                  aria-label={`Adjust ${CORNER_LABELS[i]}`}
                  onPointerDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setIsManualQuadLocked(true);
                    setActiveDragHandle({ kind: 'corner', index: i as 0 | 1 | 2 | 3 });
                  }}
                  style={{
                    left: `${pt.x * 100}%`,
                    top: `${pt.y * 100}%`,
                  }}
                  className={`absolute -translate-x-1/2 -translate-y-1/2 w-6 h-6 rounded-full border-2 shadow-lg cursor-grab active:cursor-grabbing flex items-center justify-center transition-transform hover:scale-110 ${
                    isHighConfidenceLock
                      ? 'bg-white border-emerald-500 ring-4 ring-emerald-500/30'
                      : 'bg-white border-[#E0531E] ring-4 ring-[#E0531E]/30'
                  }`}
                >
                  <span
                    className={`w-2 h-2 rounded-full ${
                      isHighConfidenceLock ? 'bg-emerald-500' : 'bg-[#E0531E]'
                    }`}
                  />
                </button>
              ))}

              {/* 4 Curved Mid-Edge Handles */}
              {detectedEdgeCurves.map((pt, i) => (
                <button
                  key={`edge-${i}`}
                  type="button"
                  data-testid={`pre-capture-edge-${i}`}
                  aria-label={`Adjust ${EDGE_LABELS[i]}`}
                  onPointerDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setIsManualQuadLocked(true);
                    setActiveDragHandle({ kind: 'edge', index: i as 0 | 1 | 2 | 3 });
                  }}
                  style={{
                    left: `${pt.x * 100}%`,
                    top: `${pt.y * 100}%`,
                  }}
                  className={`absolute -translate-x-1/2 -translate-y-1/2 w-4 h-4 rotate-45 rounded-[3px] border-2 shadow-md cursor-grab active:cursor-grabbing transition-transform hover:scale-125 ${
                    isHighConfidenceLock
                      ? 'bg-emerald-400 border-white ring-2 ring-emerald-500/40'
                      : 'bg-[#F49342] border-white ring-2 ring-[#E0531E]/40'
                  }`}
                />
              ))}
            </>
          )}

          {/* 2.5x Precision Zoomed Magnifier Loupe during Pre-Capture Handle Drag */}
          {activeDragHandle && activeLoupePoint && (
            <MagnifierLoupe
              point={activeLoupePoint}
              label={activeLoupeLabel}
              sourceElement={
                sourceMode === 'camera' ? videoRef.current : studioImgRef.current
              }
              sourceDataUrl={sourceMode === 'studio' ? studioDataUrl : undefined}
              accent={isHighConfidenceLock ? 'emerald' : 'ember'}
              zoom={2.5}
            />
          )}

          {/* Book Spread Center Spine Guide */}
          {scanMode === 'Book Split' && (
            <div className="absolute inset-y-0 left-1/2 -translate-x-1/2 w-0.5 border-l-2 border-dashed border-[#F2913D] pointer-events-none flex items-center justify-center">
              <span className="px-2 py-0.5 rounded-md bg-black/80 text-[10px] font-mono text-[#F2913D] whitespace-nowrap">
                Spine Split 50%
              </span>
            </div>
          )}

          {/* ID Card Two-Side Step Indicator */}
          {scanMode === 'ID Card' && (
            <div className="absolute bottom-3 inset-x-3 flex items-center justify-center pointer-events-none">
              <span className="px-3 py-1 rounded-md bg-black/80 text-[11px] font-semibold text-[#F2913D] border border-[#F2913D]/40">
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
                      className="flex-1 h-8 px-2.5 rounded-md bg-black/80 border border-white/20 text-[11px] text-white"
                    />
                    <button
                      type="button"
                      onClick={() => setQrResult(parseQrPayload(qrInputDraft))}
                      className="px-3 h-8 rounded-md bg-[#D4471A] text-white text-[11px] font-semibold cursor-pointer"
                    >
                      Decode
                    </button>
                  </div>
                )}
                {qrResult && (
                  <div className="p-3 rounded-xl bg-[#111114]/95 border border-[#F2913D]/40 text-left space-y-1">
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

          {/* Tap-to-Focus Reticle */}
          {tapFocusPoint && (
            <div
              style={{ left: `${tapFocusPoint.xPct}%`, top: `${tapFocusPoint.yPct}%` }}
              className="absolute -translate-x-1/2 -translate-y-1/2 w-14 h-14 rounded-xl border-2 border-[#F2913D] pointer-events-none flex items-center justify-center shadow-lg"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-[#F2913D]" />
            </div>
          )}

          {/* Blurry-Shot Confirmation Guard Overlay */}
          {pendingSoftShot && (
            <div
              data-testid="blur-guard-prompt"
              className="absolute inset-0 z-20 bg-black/75 backdrop-blur-sm flex items-center justify-center p-5"
            >
              <div className="w-full max-w-xs rounded-2xl bg-[#161619] border border-amber-400/40 p-4 text-center space-y-3 shadow-2xl">
                <div className="w-10 h-10 rounded-xl bg-amber-500/15 text-amber-300 flex items-center justify-center mx-auto">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div className="space-y-1">
                  <div className="text-sm font-semibold text-white">
                    Shot looks soft (Focus {pendingSoftShot.focusScore}/100)
                  </div>
                  <p className="text-xs text-zinc-400">
                    Hold steady or tap the document to refocus before saving.
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <button
                    type="button"
                    data-testid="blur-guard-retake-btn"
                    onClick={() => setPendingSoftShot(null)}
                    className="min-h-[38px] px-3 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-semibold text-white cursor-pointer"
                  >
                    Retake
                  </button>
                  <button
                    type="button"
                    data-testid="blur-guard-keep-btn"
                    onClick={() => {
                      setPendingSoftShot(null);
                      void captureCurrentFrame();
                    }}
                    className="min-h-[38px] px-3 py-2 rounded-xl bg-[#D4471A] hover:bg-[#B83912] text-xs font-semibold text-white cursor-pointer"
                  >
                    Keep Anyway
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Countdown Overlay */}
          {countdown !== null && (
            <div className="absolute inset-0 bg-black/45 flex items-center justify-center">
              <span className="font-mono text-6xl font-bold text-white">{countdown}</span>
            </div>
          )}

          {/* Top Viewfinder HUD: Auto-Crop Lock Status & Manual Resume Button */}
          <div className="absolute top-3 inset-x-3 flex items-center justify-between gap-2 pointer-events-none">
            <div
              data-testid="autocrop-status-badge"
              className={`px-2.5 py-1 rounded-md backdrop-blur-md text-[11px] font-medium border flex items-center gap-1.5 ${
                isHighConfidenceLock || (scanMode === 'Multi-Receipt' && detectedMultiReceipts.length > 0)
                  ? 'bg-emerald-950/85 border-emerald-500/50 text-emerald-200'
                  : 'bg-black/80 border-[#E0531E]/50 text-amber-200'
              }`}
            >
              <span>
                {scanMode === 'Multi-Receipt'
                  ? `Multi-Receipt Split · ${detectedMultiReceipts.length} Detected`
                  : isManualQuadLocked
                  ? isCurvedBorderActive
                    ? 'Curved Mesh Frame Locked'
                    : 'Manual Frame Locked'
                  : isHighConfidenceLock
                  ? `Auto-Crop Ready · ${Math.round(quadConfidence * 100)}% Lock`
                  : `${quality.message} (${Math.round(quadConfidence * 100)}%)`}
              </span>
            </div>

            {scanMode === 'Multi-Receipt' ? (
              <div className="px-2 py-1 rounded-md bg-black/75 backdrop-blur-sm text-[10px] font-mono text-emerald-300">
                Single-Shot Auto-Split
              </div>
            ) : isManualQuadLocked ? (
              <button
                type="button"
                data-testid="resume-autocrop-btn"
                onClick={handleResumeAutoCrop}
                className="pointer-events-auto px-2.5 py-1 rounded-md bg-[#E0531E] hover:bg-[#C44415] text-white text-[11px] font-semibold shadow-lg inline-flex items-center gap-1 cursor-pointer"
              >
                <Unlock className="w-3 h-3" />
                Resume Auto
              </button>
            ) : (
              <div className="px-2 py-1 rounded-md bg-black/75 backdrop-blur-sm text-[10px] font-mono text-zinc-300 flex items-center gap-1">
                <Lock className="w-2.5 h-2.5 text-emerald-400" />
                8-Node Drag Ready
              </div>
            )}
          </div>

          {/* Bottom Viewfinder Guidance Strip */}
          {scanMode !== 'QR Code' && scanMode !== 'Multi-Receipt' && (
            <div className="absolute bottom-2.5 inset-x-3 flex items-center justify-between pointer-events-none">
              <span className="px-2 py-0.5 rounded bg-black/70 text-[10px] text-zinc-300">
                Drag 4 corners or 4 diamonds to curve-fit borders before snapshot
              </span>
              {isCurvedBorderActive && (
                <span className="px-2 py-0.5 rounded bg-emerald-950/90 border border-emerald-500/40 text-[10px] font-mono text-emerald-300">
                  16×16 Mesh Dewarp
                </span>
              )}
            </div>
          )}

          {stabilityFrames > 0 && !isManualQuadLocked && (
            <div className="absolute bottom-1 inset-x-3 h-1 rounded-full bg-white/15 overflow-hidden">
              <div
                className="h-full bg-emerald-400 transition-all duration-150"
                style={{ width: `${Math.min(100, (stabilityFrames / 6) * 100)}%` }}
              />
            </div>
          )}
        </div>

        {/* Live Focus & Exposure Quality Meter + Zoom */}
        <div
          data-testid="live-optical-meter"
          className="mt-2.5 w-full max-w-[520px] px-3 py-2 rounded-xl bg-white/[0.05] border border-white/10 space-y-1.5"
        >
          <div className="grid grid-cols-2 gap-3 text-[11px]">
            {/* Focus Sharpness Meter */}
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-1">
                <span className="inline-flex items-center gap-1 text-zinc-300 font-medium">
                  <Focus className="w-3 h-3 text-emerald-400" />
                  Focus
                </span>
                <span
                  data-testid="optical-focus-readout"
                  className={`font-mono tabular-nums font-semibold ${
                    opticalMeter.focusScore >= 68
                      ? 'text-emerald-400'
                      : opticalMeter.focusScore >= 46
                      ? 'text-amber-300'
                      : 'text-red-400'
                  }`}
                >
                  {opticalMeter.focusScore}/100 · {opticalMeter.focusLabel}
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
                <div
                  className={`h-full transition-all duration-150 ${
                    opticalMeter.focusScore >= 68
                      ? 'bg-emerald-400'
                      : opticalMeter.focusScore >= 46
                      ? 'bg-amber-400'
                      : 'bg-red-500'
                  }`}
                  style={{ width: `${Math.max(4, opticalMeter.focusScore)}%` }}
                />
              </div>
            </div>

            {/* Exposure EV Meter */}
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-1">
                <span className="inline-flex items-center gap-1 text-zinc-300 font-medium">
                  <Sun className="w-3 h-3 text-[#F2913D]" />
                  Exposure
                </span>
                <span
                  data-testid="optical-exposure-readout"
                  className={`font-mono tabular-nums font-semibold ${
                    opticalMeter.exposureLabel === 'Balanced'
                      ? 'text-emerald-400'
                      : 'text-amber-300'
                  }`}
                >
                  {opticalMeter.exposureEv >= 0 ? '+' : ''}
                  {opticalMeter.exposureEv.toFixed(1)} EV · {opticalMeter.exposureLabel}
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-white/10 relative overflow-hidden">
                <div className="absolute inset-y-0 left-1/2 w-0.5 bg-white/35" />
                <div
                  className={`h-full transition-all duration-150 ${
                    opticalMeter.exposureLabel === 'Balanced' ? 'bg-emerald-400' : 'bg-[#F2913D]'
                  }`}
                  style={{
                    width: `${Math.max(6, Math.min(100, ((opticalMeter.exposureEv + 2) / 4) * 100))}%`,
                  }}
                />
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-white/[0.08] text-[11px] text-zinc-400">
            <span
              className={`inline-flex items-center gap-1.5 ${
                !opticalMeter.overallReady ? 'text-amber-300 font-medium' : 'text-zinc-300'
              }`}
            >
              {!opticalMeter.overallReady && <AlertTriangle className="w-3.5 h-3.5 shrink-0" />}
              {scanMode === 'Multi-Receipt' && detectedMultiReceipts.length > 0
                ? `${detectedMultiReceipts.length} receipts detected — shutter splits all at once`
                : scanMode === 'Long Receipt'
                ? `Frame ${longReceiptStep + 1} · Overlap ~30% vertically, then Stitch Panorama`
                : opticalMeter.warningMessage ?? 'Focus & exposure optimal — ready to capture'}
            </span>

            <div className="flex items-center gap-3 shrink-0">
              <label className="inline-flex items-center gap-1.5">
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
                  className="w-16 accent-[#D4471A]"
                />
              </label>
              {sourceMode === 'camera' && videoDevices.length > 1 && (
                <select
                  aria-label="Select camera lens"
                  data-testid="camera-lens-select"
                  value={selectedDeviceId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setSelectedDeviceId(nextId);
                    void startCamera(false, nextId);
                  }}
                  className="h-7 px-2 rounded-md bg-white/10 border border-white/15 text-[11px] text-zinc-100 max-w-[130px]"
                >
                  {videoDevices.map((dev, idx) => (
                    <option key={dev.deviceId} value={dev.deviceId} className="bg-[#111114] text-white">
                      {dev.label || `Camera Lens ${idx + 1}`}
                    </option>
                  ))}
                </select>
              )}
              {sourceMode === 'camera' && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedDeviceId('');
                    setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'));
                    void startCamera(false, '');
                  }}
                  className="inline-flex items-center gap-1 text-zinc-300 hover:text-white cursor-pointer"
                >
                  <FlipHorizontal className="w-3.5 h-3.5" />
                  Flip
                </button>
              )}
            </div>
          </div>
        </div>

        {limitNotice && (
          <div className="mt-1.5 text-xs text-emerald-400 font-medium text-center max-w-lg">
            {limitNotice}
          </div>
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
              className={`px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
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
            {scanMode === 'Long Receipt' && capturedPages.length >= 2 && (
              <button
                type="button"
                data-testid="camera-stitch-receipt-btn"
                disabled={isProcessingShot}
                onClick={() => void handleStitchLongReceipt()}
                className="shrink-0 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Layers className="w-3.5 h-3.5" />
                Stitch Panorama ({capturedPages.length})
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setCapturedPages([]);
                setLongReceiptStep(0);
              }}
              className="shrink-0 px-2.5 py-1.5 rounded-md text-xs text-zinc-400 hover:text-white inline-flex items-center gap-1 cursor-pointer"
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
            className="min-w-[84px] min-h-[44px] px-3 py-2 rounded-xl bg-white/[0.08] hover:bg-white/[0.14] border border-white/10 text-xs font-medium text-zinc-100 inline-flex items-center justify-center gap-1.5 cursor-pointer"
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
            className={`w-16 h-16 rounded-full border-4 p-1 flex items-center justify-center hover:scale-[1.03] active:scale-95 transition-transform disabled:opacity-50 cursor-pointer shrink-0 ${
              isHighConfidenceLock ? 'border-emerald-400' : 'border-[#F2913D]'
            }`}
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
              clearBatchDraftPages();
              onCompleteCapture(capturedPages, scanMode);
            }}
            className="min-w-[104px] min-h-[44px] px-4 py-2 rounded-xl bg-[#D4471A] hover:bg-[#B83912] disabled:bg-white/[0.08] disabled:text-zinc-500 text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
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
