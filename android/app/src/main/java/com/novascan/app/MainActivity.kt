package com.novascan.app

import android.os.Bundle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.Build
import androidx.compose.material.icons.rounded.Description
import androidx.compose.material.icons.rounded.Home
import androidx.compose.material.icons.rounded.Person
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.unit.dp
import androidx.fragment.app.FragmentActivity
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.novascan.app.ui.NovaScanViewModel
import com.novascan.app.ui.screens.AiAssistantScreen
import com.novascan.app.ui.screens.CameraScanScreen
import com.novascan.app.ui.screens.DocumentEditorScreen
import com.novascan.app.ui.screens.DocumentsLibraryScreen
import com.novascan.app.ui.screens.HomeScreen
import com.novascan.app.ui.screens.PdfToolsScreen
import com.novascan.app.ui.screens.ProfileSettingsScreen
import com.novascan.app.ui.theme.EmberCore
import com.novascan.app.ui.theme.NovaScanTheme
import com.novascan.app.ui.theme.ObsidianInk
import dagger.hilt.android.AndroidEntryPoint

private enum class MainTab(val label: String, val icon: ImageVector) {
    HOME("Home", Icons.Rounded.Home),
    DOCS("Documents", Icons.Rounded.Description),
    TOOLS("Tools", Icons.Rounded.Build),
    AI("AI", Icons.Rounded.AutoAwesome),
    PROFILE("Profile", Icons.Rounded.Person)
}

@AndroidEntryPoint
class MainActivity : FragmentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            val viewModel: NovaScanViewModel = hiltViewModel()
            val settings by viewModel.settings.collectAsStateWithLifecycle()

            NovaScanTheme(darkTheme = settings.darkMode) {
                NovaScanRootHost(activity = this, viewModel = viewModel)
            }
        }
    }
}

@Composable
private fun NovaScanRootHost(
    activity: FragmentActivity,
    viewModel: NovaScanViewModel
) {
    val documents by viewModel.documents.collectAsStateWithLifecycle()
    val vaultEntries by viewModel.vaultEntries.collectAsStateWithLifecycle()
    val settings by viewModel.settings.collectAsStateWithLifecycle()
    val busyMessage by viewModel.busyMessage.collectAsStateWithLifecycle()
    val statusBanner by viewModel.statusBanner.collectAsStateWithLifecycle()

    var currentTab by remember { mutableStateOf(MainTab.HOME) }
    var cameraOpen by remember { mutableStateOf(false) }
    var editingDocId by remember { mutableStateOf<String?>(null) }

    val snackbarHostState = remember { SnackbarHostState() }
    LaunchedEffect(statusBanner) {
        statusBanner?.let {
            snackbarHostState.showSnackbar(it)
            viewModel.clearBanner()
        }
    }

    if (cameraOpen) {
        CameraScanScreen(
            autoCaptureEnabled = settings.autoCaptureEnabled,
            onClose = { cameraOpen = false },
            onCommitCaptures = { files, quads ->
                cameraOpen = false
                viewModel.saveScannedBatch(files, quads) { createdDocId ->
                    editingDocId = createdDocId
                }
            }
        )
        return
    }

    val editingDoc = documents.firstOrNull { it.document.id == editingDocId }
    if (editingDoc != null) {
        DocumentEditorScreen(
            activity = activity,
            doc = editingDoc,
            viewModel = viewModel,
            onBack = { editingDocId = null }
        )
        return
    }

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        snackbarHost = { SnackbarHost(snackbarHostState) },
        bottomBar = {
            FloatingObsidianDock(
                selected = currentTab,
                darkTheme = settings.darkMode,
                onSelect = { currentTab = it }
            )
        }
    ) { padding ->
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
        ) {
            when (currentTab) {
                MainTab.HOME -> HomeScreen(
                    documents = documents.filter { !it.document.trashed },
                    vaultCount = vaultEntries.size,
                    onOpenCamera = { cameraOpen = true },
                    onOpenDocument = { editingDocId = it },
                    onOpenLibrary = { currentTab = MainTab.DOCS },
                    onOpenTools = { currentTab = MainTab.TOOLS },
                    onOpenAi = { currentTab = MainTab.AI }
                )

                MainTab.DOCS -> DocumentsLibraryScreen(
                    activity = activity,
                    documents = documents,
                    vaultCount = vaultEntries.size,
                    viewModel = viewModel,
                    onOpenDocument = { editingDocId = it }
                )

                MainTab.TOOLS -> PdfToolsScreen(
                    activity = activity,
                    documents = documents.filter { !it.document.trashed },
                    viewModel = viewModel
                )

                MainTab.AI -> AiAssistantScreen(
                    documents = documents.filter { !it.document.trashed },
                    settings = settings,
                    viewModel = viewModel
                )

                MainTab.PROFILE -> ProfileSettingsScreen(
                    activity = activity,
                    settings = settings,
                    viewModel = viewModel
                )
            }

            if (busyMessage != null) {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(Color.Black.copy(alpha = 0.45f)),
                    contentAlignment = Alignment.Center
                ) {
                    Surface(
                        shape = RoundedCornerShape(24.dp),
                        color = MaterialTheme.colorScheme.surface
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 24.dp, vertical = 18.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(14.dp)
                        ) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(22.dp),
                                strokeWidth = 2.5.dp,
                                color = EmberCore
                            )
                            Text(
                                text = busyMessage.orEmpty(),
                                style = MaterialTheme.typography.bodyMedium
                            )
                        }
                    }
                }
            }
        }
    }
}

/**
 * Floating frosted pill bottom dock with circular active Obsidian / Ember indicator.
 */
@Composable
private fun FloatingObsidianDock(
    selected: MainTab,
    darkTheme: Boolean,
    onSelect: (MainTab) -> Unit
) {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .padding(horizontal = 20.dp, vertical = 12.dp),
        contentAlignment = Alignment.Center
    ) {
        Surface(
            modifier = Modifier.shadow(16.dp, RoundedCornerShape(999.dp)),
            shape = RoundedCornerShape(999.dp),
            color = if (darkTheme) Color(0xF01C1818) else Color(0xF5FFFFFF)
        ) {
            Row(
                modifier = Modifier.padding(horizontal = 8.dp, vertical = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                MainTab.entries.forEach { tab ->
                    val active = tab == selected
                    Box(
                        modifier = Modifier
                            .size(48.dp)
                            .clip(CircleShape)
                            .background(
                                when {
                                    active && darkTheme -> EmberCore
                                    active -> ObsidianInk
                                    else -> Color.Transparent
                                }
                            )
                            .clickable { onSelect(tab) },
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(
                            imageVector = tab.icon,
                            contentDescription = tab.label,
                            tint = if (active) Color.White else MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.size(22.dp)
                        )
                    }
                }
            }
        }
    }
}
