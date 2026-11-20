<template>
  <div>
    <div class="d-flex align-center mb-4">
      <h1 class="text-h5 font-weight-bold">Printers</h1>
      <v-spacer />
      <v-btn color="primary" prepend-icon="mdi-plus" @click="showForm = true">Add Printer</v-btn>
    </div>

    <v-tabs v-model="activeTab" class="mb-4" density="compact">
      <v-tab value="cards" prepend-icon="mdi-view-grid-outline">Overview</v-tab>
      <v-tab value="table" prepend-icon="mdi-table">Table</v-tab>
    </v-tabs>

    <v-tabs-window v-model="activeTab">
      <!-- ── Cards tab ───────────────────────────────────────────────────── -->
      <v-tabs-window-item value="cards">
        <div v-if="printerStore.loading && !printerStore.printers.length" class="d-flex justify-center py-12">
          <v-progress-circular indeterminate color="primary" />
        </div>

        <div v-else-if="!printerStore.printers.length" class="text-center py-12 text-medium-emphasis">
          <v-icon size="64" class="mb-3">mdi-printer-3d</v-icon>
          <div class="text-body-1">No printers added yet.</div>
          <v-btn color="primary" prepend-icon="mdi-plus" class="mt-4" @click="showForm = true">
            Add your first printer
          </v-btn>
        </div>

        <v-row v-else dense>
          <v-col
            v-for="printer in sortedPrinters"
            :key="printer.printerId"
            cols="12"
            sm="6"
            lg="4"
            xl="3"
          >
            <PrinterCard
              :printer="printer"
              @edit="openEdit"
              @sync="handleSync"
            />
          </v-col>
        </v-row>
      </v-tabs-window-item>

      <!-- ── Table tab ──────────────────────────────────────────────────── -->
      <v-tabs-window-item value="table">
        <v-text-field
          v-model="search"
          label="Search printers"
          prepend-inner-icon="mdi-magnify"
          variant="outlined"
          density="compact"
          clearable
          class="mb-4"
          style="max-width: 400px"
        />

        <PrinterTable
          :printers="printerStore.printers"
          :loading="printerStore.loading"
          :search="search"
          @edit="openEdit"
          @delete="handleDelete"
          @sync="handleSync"
        />
      </v-tabs-window-item>
    </v-tabs-window>

    <v-dialog v-model="showForm" max-width="600">
      <PrinterForm
        :printer="editingPrinter"
        @saved="handleSaved"
        @cancel="closeForm"
      />
    </v-dialog>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onActivated } from 'vue';
import PrinterTable from '@/components/tables/PrinterTable.vue';
import PrinterCard from '@/components/PrinterCard.vue';
import PrinterForm from '@/components/forms/PrinterForm.vue';
import { usePrinterStore } from '@/store/printers';

// Named so <keep-alive include="…"> in AppLayout can cache this view, which
// preserves each card's MJPEG <img> connection across navigation (no blank feed).
defineOptions({ name: 'PrintersView' });

const printerStore = usePrinterStore();

const activeTab = ref('cards');
const showForm = ref(false);
const editingPrinter = ref(null);
const search = ref('');

const PRINTER_STATUS_ORDER = { PRINTING: 0, PAUSED: 1, OPERATIONAL: 2, ERROR: 3, OFFLINE: 4, UNKNOWN: 5 };

const sortedPrinters = computed(() =>
  [...printerStore.printers].sort((a, b) =>
    (PRINTER_STATUS_ORDER[a.status] ?? 9) - (PRINTER_STATUS_ORDER[b.status] ?? 9)
  )
);

function refresh() {
  printerStore.fetchPrinters();
  // Independent of the list: backed by a 10-minute CDN manifest cache, and a
  // failure here only costs the update badge.
  printerStore.fetchFirmwareUpdates();
}

onMounted(refresh);

// On return from a cached state, do a light refresh. The store is keyed by
// printerId and cards are :key'd the same, so this reuses existing <img>
// elements rather than recreating them — the streams keep running.
onActivated(refresh);

function openEdit(printer) {
  editingPrinter.value = printer;
  showForm.value = true;
}

function closeForm() {
  showForm.value = false;
  editingPrinter.value = null;
}

async function handleSaved() {
  closeForm();
  await printerStore.fetchPrinters();
}

async function handleDelete(printerId) {
  await printerStore.deletePrinter(printerId);
}

async function handleSync(printerId) {
  await printerStore.syncStatus(printerId);
}
</script>
