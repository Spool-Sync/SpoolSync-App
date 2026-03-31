<template>
  <v-container fluid>
    <v-row align="center" class="mb-4">
      <v-col>
        <h1 class="text-h5 font-weight-bold">Timelapses</h1>
      </v-col>
    </v-row>

    <!-- Filter toolbar -->
    <v-row class="mb-2" dense>
      <v-col cols="12" sm="4" md="3">
        <v-select
          v-model="selectedPrinterId"
          :items="printerItems"
          item-title="name"
          item-value="printerId"
          label="Filter by printer"
          clearable
          hide-details
          density="compact"
          prepend-inner-icon="mdi-printer-3d"
          variant="outlined"
        />
      </v-col>
    </v-row>

    <v-data-table
      :headers="headers"
      :items="filteredTimelapses"
      :loading="loading"
      :search="search"
      item-value="key"
      class="elevation-1 rounded"
    >
      <template #top>
        <v-toolbar flat density="compact" class="px-2">
          <v-text-field
            v-model="search"
            prepend-inner-icon="mdi-magnify"
            label="Search"
            single-line
            hide-details
            density="compact"
            variant="outlined"
            style="max-width: 300px"
          />
          <v-spacer />
          <v-btn icon="mdi-refresh" variant="text" :loading="loading" @click="load" />
        </v-toolbar>
      </template>

      <template #item.printerName="{ item }">
        <v-chip
          size="small"
          color="primary"
          variant="tonal"
          prepend-icon="mdi-printer-3d"
          :to="`/printers/${item.printerId}`"
          @click.stop
        >
          {{ item.printerName }}
        </v-chip>
      </template>

      <template #item.jobId="{ item }">
        <span class="text-mono text-body-2">{{ item.jobId }}</span>
      </template>

      <template #item.actions="{ item }">
        <v-btn
          icon="mdi-play-circle-outline"
          size="small"
          variant="text"
          @click="openPreview(item)"
        />
        <v-btn
          icon="mdi-download"
          size="small"
          variant="text"
          :href="`${item.url}?token=${token}`"
          download
          target="_blank"
        />
        <v-btn
          icon="mdi-delete"
          size="small"
          variant="text"
          color="error"
          :loading="deletingKey === item.key"
          @click="confirmDelete(item)"
        />
      </template>

      <template #no-data>
        <div class="text-center py-8">
          <v-icon size="48" color="grey-lighten-2">mdi-video-off-outline</v-icon>
          <div class="text-body-2 text-medium-emphasis mt-2">No timelapse videos found</div>
        </div>
      </template>
    </v-data-table>

    <!-- Delete confirmation dialog -->
    <v-dialog v-model="deleteDialog" max-width="420">
      <v-card rounded="xl">
        <v-card-title class="pa-4 pb-2 text-subtitle-1 font-weight-bold">Delete Timelapse</v-card-title>
        <v-card-text>
          <p class="text-body-2">
            Delete the timelapse for job <strong>{{ deleteTarget?.jobId }}</strong> on
            <strong>{{ deleteTarget?.printerName }}</strong>?
          </p>
          <p class="text-caption text-medium-emphasis mt-1">
            This will permanently remove all frames and the compiled video.
          </p>
          <v-alert v-if="deleteError" type="error" variant="tonal" density="compact" class="mt-3">
            {{ deleteError }}
          </v-alert>
        </v-card-text>
        <v-card-actions class="pa-4 pt-0">
          <v-spacer />
          <v-btn :disabled="deleting" @click="deleteDialog = false">Cancel</v-btn>
          <v-btn color="error" :loading="deleting" @click="handleDelete">Delete</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- Video preview dialog -->
    <v-dialog v-model="previewDialog" max-width="900" @after-leave="previewUrl = null">
      <v-card>
        <v-card-title class="d-flex align-center">
          <span>{{ previewTitle }}</span>
          <v-spacer />
          <v-btn icon="mdi-close" variant="text" @click="previewDialog = false" />
        </v-card-title>
        <v-card-text class="pa-0">
          <video
            v-if="previewUrl"
            :src="previewUrl"
            controls
            autoplay
            style="width: 100%; display: block; background: #000"
          />
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn
            prepend-icon="mdi-download"
            variant="tonal"
            color="primary"
            :href="previewUrl"
            download
            target="_blank"
          >
            Download
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </v-container>
</template>

<script setup>
import { ref, computed, onMounted, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { usePrinterStore } from '@/store/printers';
import { useAuthStore } from '@/store/auth';

const route = useRoute();
const router = useRouter();
const printerStore = usePrinterStore();
const authStore = useAuthStore();
const token = computed(() => authStore.token);

const timelapses = ref([]);
const loading = ref(false);
const search = ref('');
const selectedPrinterId = ref(route.query.printerId ?? null);
const previewDialog = ref(false);
const previewUrl = ref(null);
const previewTitle = ref('');
const deleteDialog = ref(false);
const deleteTarget = ref(null);
const deleting = ref(false);
const deletingKey = ref(null);
const deleteError = ref(null);

const headers = [
  { title: 'Printer', key: 'printerName', sortable: true },
  { title: 'Job ID', key: 'jobId', sortable: true },
  { title: 'Actions', key: 'actions', sortable: false, align: 'end' },
];

const printerItems = computed(() => printerStore.printers);

const filteredTimelapses = computed(() => {
  if (!selectedPrinterId.value) return timelapses.value;
  return timelapses.value.filter((t) => t.printerId === selectedPrinterId.value);
});

async function load() {
  loading.value = true;
  try {
    await printerStore.fetchPrinters();
    const data = await printerStore.fetchAllTimelapses();
    timelapses.value = data.map((t) => ({ ...t, key: `${t.printerId}-${t.jobId}` }));
  } finally {
    loading.value = false;
  }
}

function openPreview(item) {
  previewUrl.value = `${item.url}?token=${token.value}`;
  previewTitle.value = `${item.printerName} — ${item.jobId}`;
  previewDialog.value = true;
}

function confirmDelete(item) {
  deleteTarget.value = item;
  deleteError.value = null;
  deleteDialog.value = true;
}

async function handleDelete() {
  if (!deleteTarget.value) return;
  deleting.value = true;
  deletingKey.value = deleteTarget.value.key;
  deleteError.value = null;
  try {
    await printerStore.deleteTimelapse(deleteTarget.value.printerId, deleteTarget.value.jobId);
    timelapses.value = timelapses.value.filter((t) => t.key !== deleteTarget.value.key);
    deleteDialog.value = false;
  } catch (err) {
    deleteError.value = err.response?.data?.message || 'Failed to delete timelapse.';
  } finally {
    deleting.value = false;
    deletingKey.value = null;
  }
}

// Sync printer filter to query params
watch(selectedPrinterId, (val) => {
  router.replace({ query: val ? { printerId: val } : {} });
});

onMounted(load);
</script>
