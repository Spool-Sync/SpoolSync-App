<template>
  <div>
    <h1 class="text-h5 font-weight-bold mb-4">Dashboard</h1>

    <!-- ── Stat cards ──────────────────────────────────────────────────────── -->
    <v-row class="mb-4">
      <v-col v-for="stat in stats" :key="stat.label" cols="12" sm="6" lg>
        <v-card rounded="xl" variant="tonal" :color="stat.color" height="100%">
          <v-card-text class="d-flex align-center gap-4">
            <v-icon :icon="stat.icon" size="36" />
            <div>
              <div class="text-h4 font-weight-bold">{{ stat.value }}</div>
              <div class="text-body-2 text-medium-emphasis">{{ stat.label }}</div>
            </div>
          </v-card-text>
        </v-card>
      </v-col>
    </v-row>

    <!-- ── Printer Status strip ────────────────────────────────────────────── -->
    <v-row v-if="printerStore.printers.length" class="mb-4">
      <v-col
        v-for="printer in printerStore.printers"
        :key="printer.printerId"
        cols="12"
        sm="6"
        md="4"
        lg="3"
      >
        <v-card
          rounded="xl"
          :to="`/printers/${printer.printerId}`"
          class="printer-card"
          height="100%"
        >
          <v-card-text class="pa-3">
            <div class="d-flex align-center gap-2 mb-1">
              <v-icon size="16" class="flex-shrink-0">mdi-printer-3d</v-icon>
              <span class="text-body-2 font-weight-medium text-truncate flex-grow-1">{{ printer.name }}</span>
              <v-chip
                :color="printerStatusColor(printer.status)"
                size="x-small"
                variant="flat"
                class="flex-shrink-0"
              >{{ printerStatusLabel(printer.status) }}</v-chip>
            </div>

            <template v-if="printer.status === 'PRINTING' && printer.currentJobDetails">
              <div class="text-caption text-medium-emphasis text-truncate mb-1">
                {{ printer.currentJobDetails.fileName || 'Unnamed job' }}
              </div>
              <v-progress-linear
                :model-value="printer.currentJobDetails.progress || 0"
                color="success"
                height="4"
                rounded
                class="mb-1"
              />
              <div class="d-flex justify-space-between text-caption text-medium-emphasis">
                <span>{{ (printer.currentJobDetails.progress || 0).toFixed(0) }}%</span>
                <span v-if="printer.currentJobDetails.tempNozzle != null">
                  {{ printer.currentJobDetails.tempNozzle.toFixed(0) }}° /
                  {{ printer.currentJobDetails.tempBed?.toFixed(0) ?? '—' }}°
                </span>
              </div>
            </template>

            <div
              v-else-if="printer.status !== 'PRINTING'"
              class="text-caption text-medium-emphasis mt-1"
            >
              <span v-if="printer.status === 'OFFLINE'">Not reachable</span>
              <span v-else-if="printer.status === 'ERROR'">Check printer</span>
              <span v-else>Ready</span>
            </div>
          </v-card-text>
        </v-card>
      </v-col>
    </v-row>

    <!-- ── Charts: Usage + Material breakdown ─────────────────────────────── -->
    <v-row class="mb-4" align="stretch">
      <v-col cols="12" md="8" class="d-flex flex-column">
        <v-card rounded="xl" class="flex-grow-1">
          <v-card-title class="pa-4 pb-2">Filament Usage</v-card-title>
          <v-card-text>
            <FilamentUsageChart :series="usageTrendByType" />
          </v-card-text>
        </v-card>
      </v-col>
      <v-col cols="12" md="4" class="d-flex flex-column">
        <v-card rounded="xl" class="flex-grow-1">
          <v-card-title class="pa-4 pb-2">By Material</v-card-title>
          <v-card-text>
            <SpoolStatusChart :chart-data="materialBreakdownChart" />
          </v-card-text>
        </v-card>
      </v-col>
    </v-row>

    <!-- ── Material summary tiles ──────────────────────────────────────────── -->
    <v-card rounded="xl" class="mb-4">
      <v-card-title class="pa-4 pb-3">Material Inventory</v-card-title>
      <v-card-text class="pt-0">
        <v-row>
          <v-col
            v-for="mat in materialSummary"
            :key="mat.material"
            cols="6"
            sm="4"
            md="3"
            lg="2"
          >
            <v-card
              rounded="lg"
              variant="tonal"
              :color="materialColor(mat.material)"
              height="100%"
            >
              <v-card-text class="pa-3">
                <div class="text-subtitle-2 font-weight-bold mb-1">{{ mat.material }}</div>
                <div class="text-h6 font-weight-bold">{{ mat.count }}</div>
                <div class="text-caption text-medium-emphasis mb-2">
                  {{ mat.count === 1 ? 'spool' : 'spools' }} ·
                  {{ mat.totalGrams >= 1000 ? (mat.totalGrams / 1000).toFixed(1) + ' kg' : mat.totalGrams + ' g' }}
                </div>
                <!-- Color swatches -->
                <div class="d-flex flex-wrap gap-1">
                  <span
                    v-for="hex in mat.swatches"
                    :key="hex"
                    :style="{ background: hex, width: '12px', height: '12px', borderRadius: '50%', display: 'inline-block', border: '1px solid rgba(0,0,0,0.15)' }"
                  />
                </div>
              </v-card-text>
            </v-card>
          </v-col>
        </v-row>
      </v-card-text>
    </v-card>

    <!-- ── Remaining by Filament Type ──────────────────────────────────────── -->
    <v-card rounded="xl" class="mb-4">
      <v-card-title class="pa-4 pb-2">Remaining by Filament Type</v-card-title>
      <v-card-text>
        <FilamentTypeChart :items="typeBreakdown" />
      </v-card-text>
    </v-card>

    <!-- ── Bottom row: Low Stock + Recently Added ──────────────────────────── -->
    <v-row align="stretch">
      <!-- Low Stock -->
      <v-col cols="12" md="6" class="d-flex flex-column">
        <v-card
          v-if="lowStockSpools.length"
          rounded="xl"
          color="warning"
          variant="tonal"
          class="flex-grow-1"
        >
          <v-card-title class="pa-4 pb-2">
            <v-icon icon="mdi-alert-outline" class="mr-2" />
            Low Stock ({{ lowStockSpools.length }})
          </v-card-title>
          <v-card-text class="pt-0">
            <div
              v-for="spool in lowStockSpools"
              :key="spool.spoolId"
              class="d-flex align-center gap-2 py-2 low-stock-row"
              @click="uiStore.openSpoolDetail(spool.spoolId)"
              style="cursor: pointer"
            >
              <!-- Color swatch -->
              <span
                :style="{
                  width: '10px', height: '10px', borderRadius: '50%', flexShrink: 0,
                  background: spool.filamentType?.colorHex || '#9E9E9E',
                  border: '1px solid rgba(0,0,0,0.2)'
                }"
              />
              <div class="flex-grow-1 min-width-0">
                <div class="text-body-2 text-truncate">
                  {{ spool.filamentType?.brand }} {{ spool.filamentType?.name }}
                </div>
                <v-progress-linear
                  :model-value="lowStockPercent(spool)"
                  color="warning"
                  height="3"
                  rounded
                  class="mt-1"
                />
              </div>
              <div class="text-right flex-shrink-0">
                <div class="text-caption font-weight-medium">{{ spoolRemaining(spool) }}g</div>
                <v-chip size="x-small" variant="text" class="px-0 text-caption">{{ spool.filamentType?.material }}</v-chip>
              </div>
            </div>
          </v-card-text>
        </v-card>
        <v-card v-else rounded="xl" color="success" variant="tonal" class="flex-grow-1">
          <v-card-text class="d-flex align-center gap-3 py-6">
            <v-icon icon="mdi-check-circle-outline" size="32" />
            <div>
              <div class="text-body-1 font-weight-medium">All spools well stocked</div>
              <div class="text-caption text-medium-emphasis">No reorder alerts</div>
            </div>
          </v-card-text>
        </v-card>
      </v-col>

      <!-- Recently Added -->
      <v-col cols="12" md="6" class="d-flex flex-column">
        <v-card rounded="xl" class="flex-grow-1">
          <v-card-title class="pa-4 pb-2">Recently Added</v-card-title>
          <v-card-text class="pt-0">
            <div
              v-for="spool in recentlyAdded"
              :key="spool.spoolId"
              class="d-flex align-center gap-2 py-2"
              style="cursor: pointer"
              @click="uiStore.openSpoolDetail(spool.spoolId)"
            >
              <span
                :style="{
                  width: '10px', height: '10px', borderRadius: '50%', flexShrink: 0,
                  background: spool.filamentType?.colorHex || '#9E9E9E',
                  border: '1px solid rgba(0,0,0,0.2)'
                }"
              />
              <div class="flex-grow-1 min-width-0">
                <div class="text-body-2 text-truncate">
                  {{ spool.filamentType?.brand }} {{ spool.filamentType?.name }}
                </div>
                <div class="text-caption text-medium-emphasis">
                  {{ spoolRemaining(spool) }}g remaining
                </div>
              </div>
              <div class="text-right flex-shrink-0">
                <v-chip size="x-small" variant="tonal" :color="materialColor(spool.filamentType?.material)">
                  {{ spool.filamentType?.material }}
                </v-chip>
                <div class="text-caption text-medium-emphasis mt-1">{{ formatDate(spool.dateAdded) }}</div>
              </div>
            </div>
            <div v-if="!recentlyAdded.length" class="text-caption text-medium-emphasis py-4 text-center">
              No spools added yet
            </div>
          </v-card-text>
        </v-card>
      </v-col>
    </v-row>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from "vue";
import SpoolStatusChart from "@/components/charts/SpoolStatusChart.vue";
import FilamentTypeChart from "@/components/charts/FilamentTypeChart.vue";
import FilamentUsageChart from "@/components/charts/FilamentUsageChart.vue";
import { useSpoolStore } from "@/store/spools";
import { usePrinterStore } from "@/store/printers";
import { useUiStore } from "@/store/ui";
import apiClient from "@/services/apiClient";

const uiStore = useUiStore();

const spoolStore = useSpoolStore();
const printerStore = usePrinterStore();
const usageTrendByType = ref([]);

onMounted(async () => {
  const [, trendRes] = await Promise.all([
    Promise.all([spoolStore.fetchSpools(), printerStore.fetchPrinters()]),
    apiClient.get("/spools/usage-trend-by-type"),
  ]);
  usageTrendByType.value = trendRes.data;
});

// ── Helpers ────────────────────────────────────────────────────────────────────

function spoolRemaining(spool) {
  const sw = spool.coreWeight_g ?? spool.filamentType?.spoolWeight_g ?? 200;
  return Math.round(Math.max(0, spool.currentWeight_g - sw));
}

function lowStockPercent(spool) {
  const threshold = spool.filamentType?.reorderThreshold_g ?? 200;
  const remaining = spoolRemaining(spool);
  return Math.min(100, Math.round((remaining / threshold) * 100));
}

function formatDate(dateStr) {
  if (!dateStr) return '';
  return new Date(dateStr).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

const MATERIAL_COLORS = {
  PLA:    '#4CAF50',
  PETG:   '#2196F3',
  ABS:    '#F44336',
  ASA:    '#FF9800',
  TPU:    '#9C27B0',
  Nylon:  '#00BCD4',
  PA:     '#00BCD4',
  PC:     '#795548',
  HIPS:   '#607D8B',
  PVA:    '#009688',
};

function materialColor(mat) {
  if (!mat) return 'grey';
  return MATERIAL_COLORS[mat] ? undefined : 'primary'; // let chip pick a tonal
}

function materialColorHex(mat) {
  return MATERIAL_COLORS[mat] ?? '#90CAF9';
}

const STATUS_CONFIG = {
  PRINTING:    { color: 'success',  label: 'Printing'    },
  OPERATIONAL: { color: 'primary',  label: 'Ready'       },
  PAUSED:      { color: 'warning',  label: 'Paused'      },
  ERROR:       { color: 'error',    label: 'Error'       },
  OFFLINE:     { color: 'default',  label: 'Offline'     },
  UNKNOWN:     { color: 'default',  label: 'Unknown'     },
};

function printerStatusColor(status) {
  return STATUS_CONFIG[status]?.color ?? 'default';
}

function printerStatusLabel(status) {
  return STATUS_CONFIG[status]?.label ?? status;
}

// ── Computed ───────────────────────────────────────────────────────────────────

const activeSpools = computed(() =>
  spoolStore.spools.filter(s => s.status === 'ACTIVE')
);

const totalInventoryKg = computed(() => {
  const grams = activeSpools.value.reduce((sum, s) => sum + spoolRemaining(s), 0);
  return (grams / 1000).toFixed(1);
});

const distinctMaterials = computed(() =>
  new Set(activeSpools.value.map(s => s.filamentType?.material).filter(Boolean)).size
);

const lowStockSpools = computed(() =>
  spoolStore.spools.filter(s => s.orderStatus === 'REORDER_NEEDED')
);

const stats = computed(() => [
  {
    label: 'Active Spools',
    value: activeSpools.value.length,
    icon: 'mdi-movie-roll',
    color: 'primary',
  },
  {
    label: 'Inventory',
    value: totalInventoryKg.value + ' kg',
    icon: 'mdi-weight-kilogram',
    color: 'teal',
  },
  {
    label: 'Materials',
    value: distinctMaterials.value,
    icon: 'mdi-palette-swatch-outline',
    color: 'purple',
  },
  {
    label: 'Low Stock',
    value: lowStockSpools.value.length,
    icon: 'mdi-alert-outline',
    color: 'warning',
  },
  {
    label: 'Printing Now',
    value: printerStore.printers.filter(p => p.status === 'PRINTING').length,
    icon: 'mdi-printer-3d-nozzle',
    color: 'success',
  },
]);

// Material breakdown donut — spool count per material type
const materialBreakdownChart = computed(() => {
  const map = {};
  activeSpools.value.forEach(s => {
    const mat = s.filamentType?.material ?? 'Unknown';
    map[mat] = (map[mat] || 0) + 1;
  });
  const labels = Object.keys(map);
  return {
    labels,
    datasets: [{
      data: Object.values(map),
      backgroundColor: labels.map(m => materialColorHex(m)),
    }],
  };
});

// Material summary tiles — one per distinct material
const materialSummary = computed(() => {
  const map = {};
  activeSpools.value.forEach(s => {
    const mat = s.filamentType?.material ?? 'Unknown';
    if (!map[mat]) map[mat] = { material: mat, count: 0, totalGrams: 0, hexSet: new Set() };
    map[mat].count++;
    map[mat].totalGrams += spoolRemaining(s);
    if (s.filamentType?.colorHex) map[mat].hexSet.add(s.filamentType.colorHex);
  });
  return Object.values(map)
    .sort((a, b) => b.totalGrams - a.totalGrams)
    .map(m => ({ ...m, swatches: [...m.hexSet].slice(0, 8) }));
});

// Remaining by filament type bar chart
const typeBreakdown = computed(() => {
  const map = {};
  spoolStore.spools.forEach(s => {
    const ft = s.filamentType;
    if (!ft) return;
    const key = ft.filamentTypeId;
    const label = `${ft.brand} ${ft.name}${ft.color ? ` · ${ft.color}` : ''}`;
    const remaining = spoolRemaining(s);
    if (!map[key]) map[key] = { label, value: 0, hex: ft.colorHex || null };
    map[key].value += remaining;
  });
  return Object.values(map).sort((a, b) => b.value - a.value);
});

// Recently added active spools
const recentlyAdded = computed(() =>
  [...activeSpools.value]
    .sort((a, b) => new Date(b.dateAdded) - new Date(a.dateAdded))
    .slice(0, 6)
);
</script>
