<template>
  <div
    class="fill-height"
    @dragover.prevent="onPageDragOver"
    @dragleave="onPageDragLeave"
    @drop.prevent="onPageDrop"
  >
    <!-- Page-level drop overlay -->
    <div v-if="pageDragOver" class="page-drop-overlay">
      <div class="page-drop-inner">
        <v-icon size="64" class="mb-4">mdi-file-upload-outline</v-icon>
        <div class="text-h6 font-weight-bold">Drop to upload</div>
        <div class="text-body-2 mt-1 text-medium-emphasis">.gcode and .bgcode files</div>
      </div>
    </div>

    <!-- Page upload progress snackbar -->
    <v-snackbar
      v-model="pageUploadSnackbar"
      :timeout="pageUploadError ? 5000 : -1"
      :color="pageUploadError ? 'error' : 'surface'"
      location="bottom right"
      rounded="xl"
      elevation="4"
      min-width="320"
    >
      <div v-if="pageUploadError" class="d-flex align-center ga-2">
        <v-icon color="error">mdi-alert-circle</v-icon>
        <span class="text-body-2">{{ pageUploadError }}</span>
      </div>
      <div v-else class="d-flex flex-column ga-1">
        <div class="d-flex align-center ga-2 mb-1">
          <v-icon size="18" color="primary">mdi-file-upload-outline</v-icon>
          <span class="text-body-2 font-weight-medium text-truncate" style="max-width: 220px">{{ pageUploadFileName }}</span>
        </div>
        <v-progress-linear
          v-model="pageUploadProgress"
          color="primary"
          height="4"
          rounded
          bg-color="surface-variant"
        />
        <div class="text-caption text-medium-emphasis text-right">{{ pageUploadProgress }}%</div>
      </div>
    </v-snackbar>

    <!-- Header -->
    <div class="d-flex align-center mb-4">
      <h1 class="text-h5 font-weight-bold">Files</h1>
      <v-spacer />
      <v-btn
        prepend-icon="mdi-upload"
        color="primary"
        variant="tonal"
        @click="uploadDialog = true"
      >
        Upload
      </v-btn>
    </div>

    <!-- Files table -->
    <v-card rounded="xl">
      <v-card-text v-if="fileStore.loading" class="d-flex justify-center py-12">
        <v-progress-circular indeterminate size="48" color="primary" />
      </v-card-text>

      <v-card-text
        v-else-if="fileStore.files.length === 0"
        class="text-center text-medium-emphasis py-14"
      >
        <v-icon size="56" class="mb-3" style="opacity: 0.3">mdi-file-code-outline</v-icon>
        <div class="text-body-1 mb-1">No files yet</div>
        <div class="text-caption">Upload .gcode or .bgcode files to get started</div>
      </v-card-text>

      <v-data-table
        v-else
        :headers="headers"
        :items="fileStore.files"
        :items-per-page="25"
        :items-per-page-options="[10, 25, 50]"
        rounded="xl"
        hover
      >
        <!-- Name column -->
        <template #item.name="{ item }">
          <div class="d-flex align-center ga-2">
            <v-chip
              size="x-small"
              :color="item.name.endsWith('.bgcode') ? 'blue' : 'green'"
              variant="tonal"
              label
            >
              {{ item.name.endsWith('.bgcode') ? 'bgcode' : 'gcode' }}
            </v-chip>
            <span class="text-body-2 font-weight-medium text-truncate" style="max-width: 260px">
              {{ item.name }}
            </span>
          </div>
        </template>

        <!-- Printer model column -->
        <template #item.printerModel="{ item }">
          <v-chip v-if="item.printerModel" size="x-small" variant="tonal" color="purple">
            {{ item.printerModel }}
          </v-chip>
          <span v-else class="text-medium-emphasis">—</span>
        </template>

        <!-- Materials column -->
        <template #item.tools="{ item }">
          <div v-if="item.tools?.length" class="d-flex flex-wrap ga-1">
            <v-chip
              v-for="t in item.tools.slice(0, 4)"
              :key="t.tool"
              size="x-small"
              variant="tonal"
              :style="t.color ? { borderLeft: `3px solid ${t.color}` } : {}"
            >
              T{{ t.tool + 1 }}: {{ t.material ?? '?' }}
            </v-chip>
            <v-chip v-if="item.tools.length > 4" size="x-small" variant="outlined">
              +{{ item.tools.length - 4 }}
            </v-chip>
          </div>
          <span v-else class="text-medium-emphasis">—</span>
        </template>

        <!-- Estimated time column -->
        <template #item.estimatedTime="{ item }">
          <span v-if="item.estimatedTime" class="text-body-2">{{ formatTime(item.estimatedTime) }}</span>
          <span v-else class="text-medium-emphasis">—</span>
        </template>

        <!-- Filament used column -->
        <template #item.filamentUsed="{ item }">
          <v-chip v-if="item.filamentUsed" size="x-small" color="orange" variant="tonal">
            {{ Math.round(item.filamentUsed) }}g
          </v-chip>
          <span v-else class="text-medium-emphasis">—</span>
        </template>

        <!-- Size column -->
        <template #item.size="{ item }">
          <span class="text-body-2 text-medium-emphasis">{{ formatSize(item.size) }}</span>
        </template>

        <!-- Date column -->
        <template #item.createdAt="{ item }">
          <span class="text-caption text-medium-emphasis">{{ formatDate(item.createdAt) }}</span>
        </template>

        <!-- Actions column -->
        <template #item.actions="{ item }">
          <div class="d-flex ga-1 justify-end">
            <v-tooltip location="top" text="Send to printer">
              <template #activator="{ props: tip }">
                <v-btn
                  v-bind="tip"
                  icon="mdi-printer-3d"
                  size="small"
                  variant="text"
                  color="primary"
                  @click.stop="openPrintDialog(item)"
                />
              </template>
            </v-tooltip>
            <v-tooltip location="top" text="Delete file">
              <template #activator="{ props: tip }">
                <v-btn
                  v-bind="tip"
                  icon="mdi-delete"
                  size="small"
                  variant="text"
                  color="error"
                  :loading="deletingId === item.fileId"
                  @click.stop="handleDelete(item)"
                />
              </template>
            </v-tooltip>
          </div>
        </template>
      </v-data-table>
    </v-card>

    <!-- ── Upload Dialog ────────────────────────────────────────────── -->
    <v-dialog v-model="uploadDialog" max-width="520">
      <v-card rounded="xl">
        <v-card-title class="pa-4 pb-2 text-subtitle-1 font-weight-bold">Upload File</v-card-title>
        <v-card-text>
          <!-- Drag-drop zone -->
          <div
            class="upload-zone rounded-xl pa-8 d-flex flex-column align-center justify-center text-center"
            :class="{ 'upload-zone--over': dragOver }"
            @dragover.prevent="dragOver = true"
            @dragleave="dragOver = false"
            @drop.prevent="onDrop"
            @click="$refs.fileInput.click()"
          >
            <v-icon size="48" class="mb-3" style="opacity: 0.5">mdi-file-upload-outline</v-icon>
            <div class="text-body-2 font-weight-medium mb-1">
              Drag & drop a file here, or click to browse
            </div>
            <div class="text-caption text-medium-emphasis">.gcode and .bgcode files, up to 500 MB</div>
            <input
              ref="fileInput"
              type="file"
              accept=".gcode,.bgcode"
              style="display: none"
              @change="onFileInputChange"
            />
          </div>

          <!-- Selected file info -->
          <div v-if="selectedFile" class="mt-4">
            <v-alert type="info" variant="tonal" density="compact" class="mb-3">
              <div class="d-flex align-center ga-2">
                <v-icon size="16">mdi-file-code-outline</v-icon>
                <span class="text-body-2 font-weight-medium">{{ selectedFile.name }}</span>
                <span class="text-caption text-medium-emphasis ml-auto">{{ formatSize(selectedFile.size) }}</span>
              </div>
            </v-alert>

            <!-- Upload progress -->
            <v-progress-linear
              v-if="uploading"
              v-model="uploadProgress"
              color="primary"
              height="6"
              rounded
              class="mb-2"
            />
            <div v-if="uploading" class="text-caption text-medium-emphasis text-center">
              Uploading… {{ uploadProgress }}%
            </div>
          </div>

          <v-alert v-if="uploadError" type="error" variant="tonal" density="compact" class="mt-3">
            {{ uploadError }}
          </v-alert>
        </v-card-text>
        <v-card-actions class="pa-4 pt-0">
          <v-spacer />
          <v-btn :disabled="uploading" @click="closeUploadDialog">Cancel</v-btn>
          <v-btn
            color="primary"
            :disabled="!selectedFile"
            :loading="uploading"
            @click="confirmUpload"
          >
            Upload
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- ── Print Dialog ──────────────────────────────────────────────── -->
    <v-dialog v-model="printDialog" max-width="520">
      <v-card rounded="xl">
        <v-card-title class="pa-4 pb-2 text-subtitle-1 font-weight-bold">
          Send to Printer
        </v-card-title>
        <v-card-text>
          <div v-if="printTarget" class="mb-4">
            <div class="text-caption text-medium-emphasis mb-1">File</div>
            <div class="d-flex align-center ga-2">
              <v-chip size="x-small" variant="tonal" :color="printTarget.name.endsWith('.bgcode') ? 'blue' : 'green'" label>
                {{ printTarget.name.endsWith('.bgcode') ? 'bgcode' : 'gcode' }}
              </v-chip>
              <span class="text-body-2 font-weight-medium">{{ printTarget.name }}</span>
            </div>
            <div v-if="printTarget.printerModel" class="text-caption text-medium-emphasis mt-1">
              Designed for: <strong>{{ printTarget.printerModel }}</strong>
            </div>
          </div>

          <div class="text-caption text-medium-emphasis font-weight-bold text-uppercase mb-2">
            Select Printer
          </div>

          <div v-if="filePrinters.length === 0" class="text-body-2 text-medium-emphasis py-4 text-center">
            No compatible printers available
          </div>

          <v-list v-else density="compact" nav class="pa-0">
            <v-list-item
              v-for="p in filePrinters"
              :key="p.printerId"
              :value="p.printerId"
              :active="selectedPrinterId === p.printerId"
              rounded="lg"
              @click="selectedPrinterId = p.printerId"
            >
              <template #prepend>
                <v-icon size="20" class="mr-2">mdi-printer-3d</v-icon>
              </template>
              <template #title>
                <span class="text-body-2">{{ p.name }}</span>
              </template>
              <template #subtitle>
                <span class="text-caption">{{ p.type }}</span>
              </template>
              <template #append>
                <v-chip
                  v-if="printTarget?.printerModel && p.name.includes(printTarget.printerModel)"
                  size="x-small"
                  color="success"
                  variant="tonal"
                  class="ml-2"
                >
                  Compatible
                </v-chip>
                <v-chip
                  size="x-small"
                  :color="printerStatusColor(p.status)"
                  variant="tonal"
                  class="ml-1"
                >
                  {{ p.status }}
                </v-chip>
              </template>
            </v-list-item>
          </v-list>

        </v-card-text>
        <v-card-actions class="pa-4 pt-0">
          <v-spacer />
          <v-btn @click="closePrintDialog">Cancel</v-btn>
          <v-btn
            :disabled="!selectedPrinterId"
            prepend-icon="mdi-upload"
            @click="confirmPrint(false)"
          >
            Upload
          </v-btn>
          <v-btn
            color="primary"
            :disabled="!selectedPrinterId"
            prepend-icon="mdi-printer-3d"
            @click="confirmPrint(true)"
          >
            Print
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue';
import { useFileStore } from '@/store/files';
import { usePrinterStore } from '@/store/printers';
import { useUiStore } from '@/store/ui';

const fileStore = useFileStore();
const printerStore = usePrinterStore();
const uiStore = useUiStore();

const headers = [
  { title: 'Name', key: 'name', sortable: false },
  { title: 'Printer', key: 'printerModel', sortable: false },
  { title: 'Materials', key: 'tools', sortable: false },
  { title: 'Est. Time', key: 'estimatedTime', sortable: false },
  { title: 'Filament', key: 'filamentUsed', sortable: false },
  { title: 'Size', key: 'size', sortable: false },
  { title: 'Uploaded', key: 'createdAt', sortable: false },
  { title: 'Actions', key: 'actions', sortable: false, align: 'end' },
];

// Upload state
const uploadDialog = ref(false);
const selectedFile = ref(null);
const uploading = ref(false);
const uploadProgress = ref(0);
const uploadError = ref(null);
const dragOver = ref(false);
const fileInput = ref(null);

// Delete state
const deletingId = ref(null);

// Print state
const printDialog = ref(false);
const printTarget = ref(null);
const selectedPrinterId = ref(null);


const filePrinters = computed(() =>
  printerStore.printers.filter((p) => p.features?.includes('file_print'))
);

onMounted(async () => {
  await Promise.all([fileStore.fetchFiles(), printerStore.fetchPrinters()]);
});

// ── Page-level drag & drop ──────────────────────────────────────────

const pageDragOver = ref(false);
const pageUploadSnackbar = ref(false);
const pageUploadFileName = ref('');
const pageUploadProgress = ref(0);
const pageUploadError = ref(null);
let pageDragCounter = 0;

function onPageDragOver(event) {
  if (!event.dataTransfer?.types?.includes('Files')) return;
  pageDragCounter++;
  pageDragOver.value = true;
}

function onPageDragLeave() {
  pageDragCounter--;
  if (pageDragCounter <= 0) {
    pageDragCounter = 0;
    pageDragOver.value = false;
  }
}

async function onPageDrop(event) {
  pageDragCounter = 0;
  pageDragOver.value = false;
  // Ignore drops that land inside the upload dialog's own drop zone
  if (uploadDialog.value) return;
  const file = event.dataTransfer?.files[0];
  if (!file) return;
  if (!/\.(gcode|bgcode)$/i.test(file.name)) {
    pageUploadError.value = 'Only .gcode and .bgcode files are accepted.';
    pageUploadSnackbar.value = true;
    return;
  }
  pageUploadFileName.value = file.name;
  pageUploadProgress.value = 0;
  pageUploadError.value = null;
  pageUploadSnackbar.value = true;
  try {
    await fileStore.uploadFile(file, (e) => {
      pageUploadProgress.value = e.total ? Math.round((e.loaded / e.total) * 100) : 0;
    });
    pageUploadSnackbar.value = false;
  } catch (err) {
    pageUploadError.value = err.response?.data?.message || 'Upload failed. Please try again.';
  }
}

// ── Upload ──────────────────────────────────────────────────────────

function onDrop(event) {
  dragOver.value = false;
  const file = event.dataTransfer.files[0];
  if (file) setSelectedFile(file);
}

function onFileInputChange(event) {
  const file = event.target.files[0];
  if (file) setSelectedFile(file);
}

function setSelectedFile(file) {
  if (!/\.(gcode|bgcode)$/i.test(file.name)) {
    uploadError.value = 'Only .gcode and .bgcode files are accepted.';
    return;
  }
  uploadError.value = null;
  selectedFile.value = file;
}

function closeUploadDialog() {
  uploadDialog.value = false;
  selectedFile.value = null;
  uploadError.value = null;
  uploadProgress.value = 0;
  if (fileInput.value) fileInput.value.value = '';
}

async function confirmUpload() {
  if (!selectedFile.value) return;
  uploading.value = true;
  uploadProgress.value = 0;
  uploadError.value = null;
  try {
    await fileStore.uploadFile(selectedFile.value, (e) => {
      uploadProgress.value = e.total ? Math.round((e.loaded / e.total) * 100) : 0;
    });
    closeUploadDialog();
  } catch (err) {
    uploadError.value = err.response?.data?.message || 'Upload failed. Please try again.';
  } finally {
    uploading.value = false;
  }
}

// ── Delete ──────────────────────────────────────────────────────────

async function handleDelete(file) {
  deletingId.value = file.fileId;
  try {
    await fileStore.deleteFile(file.fileId);
  } finally {
    deletingId.value = null;
  }
}

// ── Print ───────────────────────────────────────────────────────────

function openPrintDialog(file) {
  printTarget.value = file;
  selectedPrinterId.value = null;
  printDialog.value = true;
}

function closePrintDialog() {
  printDialog.value = false;
  printTarget.value = null;
  selectedPrinterId.value = null;
}

function confirmPrint(withStart = true) {
  if (!selectedPrinterId.value || !printTarget.value) return;

  const file = printTarget.value;
  const printerId = selectedPrinterId.value;
  const printer = filePrinters.value.find((p) => p.printerId === printerId);

  // Generate uploadId upfront so we can register the snackbar before the request starts
  const uploadId = `${printerId}_${file.fileId}_${Date.now()}`;

  closePrintDialog();

  uiStore.startPrintUpload({
    uploadId,
    fileName: file.name,
    printerName: printer?.name ?? '',
    icon: withStart ? 'mdi-printer-3d' : 'mdi-upload',
  });

  fileStore.printFile(file.fileId, printerId, { printAfterUpload: withStart, uploadId })
    .then(() => uiStore.completePrintUpload({ uploadId, withStart }))
    .catch((err) => uiStore.failPrintUpload({ uploadId, message: err.response?.data?.message || 'Failed to send file to printer.' }));
}

// ── Formatters ──────────────────────────────────────────────────────

function formatTime(seconds) {
  if (!seconds) return null;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function formatSize(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

function formatDate(iso) {
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function printerStatusColor(status) {
  switch (status) {
    case 'OPERATIONAL': return 'success';
    case 'PRINTING': return 'primary';
    case 'PAUSED': return 'warning';
    case 'ERROR': return 'error';
    default: return 'default';
  }
}
</script>

<style scoped>
.page-drop-overlay {
  position: fixed;
  inset: 0;
  z-index: 9999;
  background: rgba(var(--v-theme-primary), 0.12);
  backdrop-filter: blur(4px);
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
}

.page-drop-inner {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  border: 3px dashed rgba(var(--v-theme-primary), 0.7);
  border-radius: 24px;
  padding: 64px 96px;
  color: rgb(var(--v-theme-primary));
  background: rgba(var(--v-theme-surface), 0.85);
}

.upload-zone {
  border: 2px dashed rgba(var(--v-border-color), 0.4);
  cursor: pointer;
  transition: border-color 0.2s, background 0.2s;
  min-height: 160px;
}

.upload-zone:hover,
.upload-zone--over {
  border-color: rgba(var(--v-theme-primary), 0.6);
  background: rgba(var(--v-theme-primary), 0.04);
}
</style>
