<template>
  <v-card rounded="xl">
    <v-card-title class="pa-4">{{
      spool ? "Edit Spool" : "Add Spool"
    }}</v-card-title>
    <v-card-text>
      <v-form ref="form" @submit.prevent="handleSubmit">
        <!-- ── EDIT MODE ── -->
        <template v-if="spool">
          <!-- Filament type header -->
          <div
            v-if="spool.filamentType"
            class="d-flex align-center mb-4 pa-3 rounded-lg"
            style="
              background: rgba(var(--v-theme-surface-variant), 0.4);
              border: 1px solid rgba(var(--v-border-color), 0.12);
              gap: 10px;
            "
          >
            <div
              class="rounded-circle flex-shrink-0"
              :style="{
                width: '22px',
                height: '22px',
                background: spool.filamentType.colorHex || '#9e9e9e',
              }"
            />
            <div style="min-width: 0">
              <div class="text-body-2 font-weight-medium text-truncate">
                {{ spool.filamentType.brand }} · {{ spool.filamentType.material }}
              </div>
              <div class="text-caption text-medium-emphasis text-truncate">
                {{ spool.filamentType.name }}{{ spool.filamentType.color ? ` · ${spool.filamentType.color}` : "" }}
              </div>
            </div>
          </div>

          <!-- ── Weight ── -->
          <div class="edit-section-label mb-2">
            <v-icon size="13">mdi-scale</v-icon>
            Weight
          </div>

          <!-- Ingest mode -->
          <div
            v-if="showIngest"
            class="pa-3 rounded-lg mb-3"
            style="
              border: 1px solid rgba(var(--v-border-color), 0.2);
              background: rgba(var(--v-theme-surface-variant), 0.3);
            "
          >
            <div class="d-flex align-center mb-3">
              <v-select
                v-model="selectedIngestId"
                :items="ingestHolders"
                item-title="name"
                item-value="spoolHolderId"
                label="Scale / Ingest point"
                variant="outlined"
                density="compact"
                clearable
                hide-details
                class="flex-grow-1"
              />
              <v-tooltip text="Switch to manual entry" location="top">
                <template #activator="{ props: tip }">
                  <v-btn
                    v-bind="tip"
                    size="x-small"
                    variant="text"
                    icon="mdi-pencil"
                    class="ml-2"
                    @click="switchToManual"
                  />
                </template>
              </v-tooltip>
            </div>
            <div v-if="selectedIngestId">
              <div class="d-flex ga-4 mb-3">
                <div class="flex-1">
                  <div class="text-caption text-medium-emphasis mb-1">Saved weight</div>
                  <div class="text-h6 font-weight-bold">{{ Math.round(formData.currentWeight_g) }}g</div>
                  <div class="text-caption text-medium-emphasis">
                    {{ Math.round(Math.max(0, formData.currentWeight_g - effectiveCoreWeight)) }}g filament
                  </div>
                </div>
                <v-divider vertical />
                <div class="flex-1">
                  <div class="text-caption text-medium-emphasis mb-1">On scale now</div>
                  <div class="text-h6 font-weight-bold" :class="liveWeight != null ? '' : 'text-medium-emphasis'">
                    {{ liveWeight != null ? `${Math.round(liveWeight)}g` : "—" }}
                  </div>
                  <div v-if="liveWeight != null" class="text-caption text-medium-emphasis">
                    {{ Math.round(Math.max(0, liveWeight - effectiveCoreWeight)) }}g filament
                  </div>
                </div>
              </div>
              <v-btn
                color="primary"
                variant="tonal"
                size="small"
                block
                :disabled="liveWeight == null"
                @click="applyLiveWeight"
              >
                <v-icon start>mdi-check</v-icon>
                Use scale reading ({{ liveWeight != null ? `${Math.round(liveWeight)}g` : "—" }})
              </v-btn>
            </div>
            <div v-else class="text-caption text-medium-emphasis text-center py-2">
              Select an ingest point to read live weight
            </div>
          </div>

          <!-- Manual mode -->
          <v-text-field
            v-else
            v-model.number="formData.currentWeight_g"
            label="Current Weight (g)"
            type="number"
            variant="outlined"
            density="compact"
            hide-details
            required
            class="mb-3"
          >
            <template #append-inner>
              <v-tooltip text="Use ingest scale" location="top">
                <template #activator="{ props: tip }">
                  <v-btn
                    v-bind="tip"
                    size="x-small"
                    variant="text"
                    icon="mdi-scale"
                    :disabled="ingestHolders.length === 0"
                    @click="showIngest = true; persistIngestPreference(true);"
                  />
                </template>
              </v-tooltip>
            </template>
          </v-text-field>

          <!-- ── Storage ── -->
          <v-divider class="mb-3" />
          <div class="edit-section-label mb-2">
            <v-icon size="13">mdi-map-marker-outline</v-icon>
            Storage
          </div>

          <v-select
            v-model="storageLocationId"
            :items="locationStore.locations"
            item-title="name"
            item-value="storageLocationId"
            label="Location (optional)"
            variant="outlined"
            density="compact"
            clearable
            hide-details
            class="mb-3"
          >
            <template #item="{ item, props: itemProps }">
              <v-list-item
                v-bind="itemProps"
                :subtitle="storageTypeInfo(item.raw.type).label"
              >
                <template #prepend>
                  <v-icon
                    :icon="storageTypeInfo(item.raw.type).icon"
                    :color="storageTypeInfo(item.raw.type).color"
                    size="small"
                    class="mr-1"
                  />
                </template>
              </v-list-item>
            </template>
          </v-select>

          <v-text-field
            v-model.number="formData.coreWeight_g"
            label="Spool Core Weight (g)"
            type="number"
            variant="outlined"
            density="compact"
            :hint="`Filament type default: ${spool?.filamentType?.spoolWeight_g ?? 200}g`"
            persistent-hint
          />

          <!-- ── Details ── -->
          <v-divider class="mt-1 mb-3" />
          <div class="edit-section-label mb-2">
            <v-icon size="13">mdi-tag-outline</v-icon>
            Details
          </div>

          <v-text-field
            v-model="formData.nfcTagId"
            label="NFC Tag ID (optional)"
            prepend-inner-icon="mdi-nfc"
            variant="outlined"
            density="compact"
            hide-details
          />

          <!-- ── Stage to Printer ── -->
          <template v-if="printersWithHolders.length">
            <div>
              <v-divider class="mt-1 mb-3" />
              <div class="edit-section-label mb-2">
                <v-icon size="13">mdi-printer-3d</v-icon>
                Stage to Printer
              </div>

              <v-select
                v-model="selectedPrinterId"
                :items="printersWithHolders"
                item-title="name"
                item-value="printerId"
                label="Select printer"
                variant="outlined"
                density="compact"
                clearable
                hide-details
              />

              <!-- Mini printer card -->
              <div v-if="selectedPrinterData" class="stage-printer-card mt-2">
                <div class="d-flex align-center px-2 py-2 stage-printer-header">
                  <span class="text-caption font-weight-bold flex-grow-1 text-truncate">
                    {{ selectedPrinterData.name }}
                  </span>
                  <PrinterStatusChip
                    :status="selectedPrinterData.status"
                    :printer-type="selectedPrinterData.type"
                    size="x-small"
                  />
                </div>
                <v-divider />
                <div class="pa-2">
                  <div
                    v-for="holder in selectedPrinterHolders"
                    :key="holder.spoolHolderId"
                    class="stage-holder-slot mb-1"
                    :class="{ 'stage-holder-slot--selected': selectedStageHolderId === holder.spoolHolderId }"
                    @click="selectedStageHolderId = selectedStageHolderId === holder.spoolHolderId ? null : holder.spoolHolderId"
                  >
                    <div class="d-flex align-center px-2 py-1">
                      <v-icon size="13" class="mr-1 text-medium-emphasis">mdi-tray</v-icon>
                      <span class="text-caption font-weight-medium text-medium-emphasis">
                        {{ holder.slotIndex != null ? `Slot ${holder.slotIndex + 1}` : holder.name }}
                      </span>
                      <v-chip
                        v-if="selectedStageHolderId === holder.spoolHolderId"
                        size="x-small"
                        color="primary"
                        variant="tonal"
                        class="ml-auto"
                      >selected</v-chip>
                    </div>

                    <!-- Current spool -->
                    <div v-if="holder.associatedSpool" class="spool-mini mx-1 mb-1">
                      <div
                        class="spool-mini-accent"
                        :style="{ background: holder.associatedSpool.filamentType?.colorHex || '#9e9e9e' }"
                      />
                      <div class="pa-1 flex-grow-1" style="min-width: 0">
                        <div class="text-caption font-weight-medium text-truncate">
                          {{ holder.associatedSpool.filamentType?.brand }}
                          {{ holder.associatedSpool.filamentType?.name || "(unknown)" }}
                        </div>
                        <div class="text-caption text-medium-emphasis">
                          {{ Math.round(Math.max(0,
                            (holder.currentWeight_g ?? holder.associatedSpool.currentWeight_g) -
                            (holder.associatedSpool.filamentType?.spoolWeight_g ?? 200)
                          )) }}g filament
                        </div>
                      </div>
                    </div>
                    <div v-else class="text-center text-caption text-medium-emphasis py-2">
                      Empty
                    </div>

                    <!-- Staged pending chip -->
                    <div v-if="holder.stagedSpool" class="px-2 pb-1">
                      <v-chip
                        size="x-small"
                        color="warning"
                        variant="tonal"
                        prepend-icon="mdi-clock-outline"
                        class="text-truncate"
                        style="max-width: 100%"
                      >
                        Pending: {{ holder.stagedSpool.filamentType?.material }}
                      </v-chip>
                    </div>
                  </div>

                  <div v-if="stagedSuccess" class="text-caption text-success mt-1 ml-1">
                    <v-icon size="12" class="mr-1" color="success">mdi-check-circle</v-icon>
                    Staged to {{ stagedSuccess }}
                  </div>

                  <v-btn
                    v-if="selectedStageHolderId"
                    color="primary"
                    variant="tonal"
                    size="small"
                    block
                    class="mt-2"
                    :loading="staging"
                    @click="handleStage"
                  >
                    <v-icon start>mdi-tray-arrow-up</v-icon>
                    Stage Spool
                  </v-btn>
                </div>
              </div>
            </div>
          </template>
        </template>

        <!-- ── CREATE MODE: full filament selection flow ── -->
        <template v-else>
          <!-- Cascading dropdowns: Brand → Material Type → Material Name -->
          <v-select
            v-model="selectedBrand"
            :items="sortedBrands"
            item-title="title"
            item-value="value"
            label="Manufacturer"
            variant="outlined"
            density="compact"
            :loading="brandsLoading"
            required
            class="mb-2"
            @update:modelValue="onBrandChange"
          >
            <template #item="{ item, props: itemProps }">
              <v-divider v-if="item.raw.isDivider" class="my-1" />
              <v-list-item v-else v-bind="itemProps">
                <template #append>
                  <v-btn
                    :icon="
                      favoriteBrands.has(item.raw.value)
                        ? 'mdi-star'
                        : 'mdi-star-outline'
                    "
                    :color="
                      favoriteBrands.has(item.raw.value) ? 'warning' : undefined
                    "
                    size="x-small"
                    variant="text"
                    @click.stop="toggleFavorite(item.raw.value)"
                  />
                </template>
              </v-list-item>
            </template>
          </v-select>
          <v-select
            v-model="selectedMaterialType"
            :items="materialTypes"
            label="Material Type"
            variant="outlined"
            density="compact"
            :loading="materialTypesLoading"
            :disabled="!selectedBrand"
            required
            class="mb-2"
            @update:modelValue="onMaterialTypeChange"
          />
          <v-select
            v-model="selectedMaterial"
            :items="materials"
            label="Material"
            variant="outlined"
            density="compact"
            :loading="materialsLoading"
            :disabled="!selectedMaterialType"
            required
            class="mb-2"
            @update:modelValue="onMaterialChange"
          />

          <!-- Color swatch picker -->
          <div v-if="selectedMaterial" class="mb-3">
            <div class="text-caption text-medium-emphasis mb-2">Color</div>
            <div
              v-if="filamentTypeStore.loading"
              class="d-flex align-center ga-2 mb-2"
            >
              <v-progress-circular indeterminate size="18" width="2" />
              <span class="text-caption text-medium-emphasis"
                >Loading variants…</span
              >
            </div>
            <div
              v-else-if="filteredFilamentTypes.length"
              class="d-flex flex-wrap ga-2 mb-1"
            >
              <v-tooltip
                v-for="variant in filteredFilamentTypes"
                :key="variant.filamentTypeId || variant.color"
                :text="variant.color"
                :disabled="!variant.color"
                location="top"
              >
                <template #activator="{ props: tip }">
                  <div
                    v-bind="tip"
                    class="color-swatch"
                    :class="{ 'color-swatch--active': isSelected(variant) }"
                    :style="{ background: variant.colorHex || '#9e9e9e' }"
                    @click="selectVariant(variant)"
                  >
                    <v-icon v-if="isSelected(variant)" size="14" color="white"
                      >mdi-check</v-icon
                    >
                  </div>
                </template>
              </v-tooltip>
            </div>
            <p v-else class="text-body-2 text-medium-emphasis mb-1">
              No colours found for this material.
            </p>
            <p
              v-if="selectedVariant?.color"
              class="text-body-2 text-medium-emphasis mt-1"
            >
              {{ selectedVariant.color }}
            </p>
          </div>

          <!-- Weight fields -->
          <v-row dense>
            <v-col cols="6">
              <v-text-field
                v-model.number="formData.initialWeight_g"
                label="Initial Weight (g)"
                type="number"
                variant="outlined"
                density="compact"
                :disabled="initialWeightLocked"
                :hint="initialWeightLocked ? 'Standard 1 kg spool' : ''"
                persistent-hint
                required
              />
            </v-col>
            <v-col cols="6">
              <v-text-field
                v-model.number="formData.currentWeight_g"
                label="Current Weight (g)"
                type="number"
                variant="outlined"
                density="compact"
                required
              >
                <template #append-inner>
                  <v-tooltip text="Use scale" location="top">
                    <template #activator="{ props: tip }">
                      <v-btn
                        v-bind="tip"
                        size="x-small"
                        variant="text"
                        icon="mdi-scale"
                        :disabled="ingestHolders.length === 0"
                        @click="
                          showIngest = true;
                          persistIngestPreference(true);
                        "
                      />
                    </template>
                  </v-tooltip>
                </template>
              </v-text-field>
            </v-col>
          </v-row>

          <!-- Scale picker (create mode) -->
          <div v-if="showIngest && !spool" class="mb-3 pa-3 rounded-lg" style="border: 1px solid rgba(var(--v-border-color), 0.2); background: rgba(var(--v-theme-surface-variant), 0.3)">
            <div class="d-flex align-center mb-3">
              <v-select
                v-model="selectedIngestId"
                :items="ingestHolders"
                item-title="name"
                item-value="spoolHolderId"
                label="Scale / Ingest point"
                variant="outlined"
                density="compact"
                clearable
                hide-details
                class="flex-grow-1"
              />
              <v-tooltip text="Switch to manual entry" location="top">
                <template #activator="{ props: tip }">
                  <v-btn
                    v-bind="tip"
                    size="x-small"
                    variant="text"
                    icon="mdi-pencil"
                    class="ml-2"
                    @click="switchToManual"
                  />
                </template>
              </v-tooltip>
            </div>
            <div v-if="selectedIngestId" class="d-flex align-center ga-3 mb-3">
              <div>
                <div class="text-caption text-medium-emphasis mb-1">On scale now</div>
                <div class="text-h6 font-weight-bold" :class="liveWeight != null ? '' : 'text-medium-emphasis'">
                  {{ liveWeight != null ? `${Math.round(liveWeight)}g` : "—" }}
                </div>
              </div>
              <v-btn
                color="primary"
                variant="tonal"
                size="small"
                :disabled="liveWeight == null"
                class="ml-auto"
                @click="applyLiveWeight"
              >
                <v-icon start>mdi-check</v-icon>
                Use ({{ liveWeight != null ? `${Math.round(liveWeight)}g` : "—" }})
              </v-btn>
            </div>
            <div v-else class="text-caption text-medium-emphasis text-center py-2">
              Select a scale to read live weight
            </div>
          </div>

          <v-text-field
            v-if="selectedVariant"
            v-model.number="spoolCoreWeight"
            label="Empty Spool Core Weight (g)"
            type="number"
            variant="outlined"
            density="compact"
            hint="Weight of the plastic spool itself — used to calculate filament remaining"
            persistent-hint
            class="mb-2"
          />

          <v-text-field
            v-model="formData.nfcTagId"
            label="NFC Tag ID (optional)"
            prepend-inner-icon="mdi-nfc"
            variant="outlined"
            density="compact"
            class="mb-2"
          />

          <!-- Reorder threshold (per filament type) -->
          <v-row dense>
            <v-col cols="7">
              <v-text-field
                v-model.number="reorderThresholdInput"
                :label="`Filament Type Reorder Threshold (${reorderUnit})`"
                type="number"
                variant="outlined"
                density="compact"
                hint="Applies to all spools of this filament type"
                persistent-hint
                class="mb-2"
              />
            </v-col>
            <v-col cols="5">
              <v-select
                v-model="reorderUnit"
                :items="['g', 'kg', 'spools']"
                label="Unit"
                variant="outlined"
                density="compact"
                class="mb-2"
              />
            </v-col>
          </v-row>

          <v-select
            v-model="storageLocationId"
            :items="locationStore.locations"
            item-title="name"
            item-value="storageLocationId"
            label="Storage Location (optional)"
            variant="outlined"
            density="compact"
            clearable
            class="mb-2"
          >
            <template #item="{ item, props: itemProps }">
              <v-list-item
                v-bind="itemProps"
                :subtitle="storageTypeInfo(item.raw.type).label"
              >
                <template #prepend>
                  <v-icon
                    :icon="storageTypeInfo(item.raw.type).icon"
                    :color="storageTypeInfo(item.raw.type).color"
                    size="small"
                    class="mr-1"
                  />
                </template>
              </v-list-item>
            </template>
          </v-select>

          <v-select
            v-model="formData.orderStatus"
            :items="orderStatusOptions"
            label="Order Status"
            variant="outlined"
            density="compact"
            class="mb-2"
          />

          <v-textarea
            v-model="formData.notes"
            label="Notes (optional)"
            variant="outlined"
            density="compact"
            rows="2"
          />
        </template>
      </v-form>
    </v-card-text>
    <v-card-actions class="pa-4 pt-0">
      <v-spacer />
      <v-btn @click="$emit('cancel')">Cancel</v-btn>
      <v-btn
        color="primary"
        :loading="saving"
        :disabled="!spool && !selectedVariant"
        @click="handleSubmit"
        >Save</v-btn
      >
    </v-card-actions>
  </v-card>
</template>

<script setup>
import { ref, reactive, computed, watch, onMounted } from "vue";
import { useSpoolStore } from "@/store/spools";
import { useFilamentTypeStore } from "@/store/filamentTypes";
import { useSpoolHolderStore } from "@/store/spoolHolders";
import { useEsp32DeviceStore } from "@/store/esp32Devices";
import { useStorageLocationStore } from "@/store/storageLocations";
import { useAuthStore } from "@/store/auth";
import { usePrinterStore } from "@/store/printers";
import PrinterStatusChip from "@/components/PrinterStatusChip.vue";
import { useFavoriteBrands } from "@/composables/useFavoriteBrands";
import { storageTypeInfo } from "@/utils/storageTypes";

const props = defineProps({
  spool: { type: Object, default: null },
  defaults: { type: Object, default: () => ({}) },
});
const emit = defineEmits(["saved", "cancel"]);

const spoolStore = useSpoolStore();
const filamentTypeStore = useFilamentTypeStore();
const spoolHolderStore = useSpoolHolderStore();
const esp32Store = useEsp32DeviceStore();
const locationStore = useStorageLocationStore();
const authStore = useAuthStore();
const printerStore = usePrinterStore();
const { favoriteBrands, toggleFavorite } = useFavoriteBrands();

const saving = ref(false);
const initialWeightLocked = ref(false);
const reorderUnit = ref("g");
const reorderThresholdInput = ref(null);
const spoolCoreWeight = ref(200);

const orderStatusOptions = [
  "IN_STOCK",
  "REORDER_NEEDED",
  "ORDERED",
  "DELIVERED",
];

// ── Stage to printer holder ────────────────────────────────────────────────
const selectedPrinterId = ref(null);
const selectedStageHolderId = ref(null);
const staging = ref(false);
const stagedSuccess = ref(null);

watch(selectedPrinterId, () => {
  selectedStageHolderId.value = null;
});

// ── Scale / live weighing ──────────────────────────────────────────────────
const showIngest = ref(false);
const selectedIngestId = ref(null);

// All ESP32-backed spool holders — reactive, mirrors WeighView's esp32Channels
const ingestHolders = computed(() => {
  const items = [];
  for (const device of esp32Store.devices) {
    for (const holder of device.spoolHolders ?? []) {
      items.push({
        spoolHolderId: holder.spoolHolderId,
        name: `${device.name} — ${holder.name}`,
      });
    }
  }
  return items;
});

// Persist holder selection to user preferences
watch(selectedIngestId, (id) => {
  authStore.updatePreferences({ ingestStationId: id ?? null });
});

// Clear selection if the chosen holder disappears (e.g. device deleted)
watch(ingestHolders, (holders) => {
  if (
    selectedIngestId.value &&
    !holders.find((h) => h.spoolHolderId === selectedIngestId.value)
  ) {
    selectedIngestId.value = null;
  }
});

function persistIngestPreference(useIngest) {
  authStore.updatePreferences({ useIngestMode: useIngest });
}

function switchToManual() {
  showIngest.value = false;
  persistIngestPreference(false);
}

// Live weight from holderStore (kept current by WebSocket spool:update events)
const liveWeight = computed(() => {
  if (!selectedIngestId.value) return null;
  const holder = spoolHolderStore.holders.find(
    (h) => h.spoolHolderId === selectedIngestId.value,
  );
  return holder?.currentWeight_g ?? null;
});

function applyLiveWeight() {
  if (liveWeight.value != null) {
    formData.currentWeight_g = Math.round(liveWeight.value * 10) / 10;
  }
}


// Cascading dropdown state (create mode only)
const brands = ref([]);
const brandsLoading = ref(true);
const selectedBrand = ref("");

const sortedBrands = computed(() => {
  const favs = brands.value.filter((b) => favoriteBrands.value.has(b));
  const rest = brands.value.filter((b) => !favoriteBrands.value.has(b));
  if (!favs.length) return brands.value.map((b) => ({ title: b, value: b }));
  return [
    ...favs.map((b) => ({ title: b, value: b })),
    { title: "", value: "__divider__", isDivider: true, disabled: true },
    ...rest.map((b) => ({ title: b, value: b })),
  ];
});

const materialTypes = ref([]);
const materialTypesLoading = ref(false);
const selectedMaterialType = ref("");

const materials = ref([]);
const materialsLoading = ref(false);
const selectedMaterial = ref("");

const filteredFilamentTypes = ref([]);
const selectedVariant = ref(null);

// Storage location — use shared store so names show immediately (already cached)
const storageLocationId = ref(
  props.spool?.storageLocations?.[0]?.storageLocationId ?? null,
);

const formData = reactive({
  filamentTypeId: props.spool?.filamentTypeId || "",
  initialWeight_g:
    props.spool?.initialWeight_g ?? props.defaults.initialWeight_g ?? 1000,
  currentWeight_g:
    props.spool?.currentWeight_g ?? props.defaults.currentWeight_g ?? 1000,
  // Only pre-fill if there's an explicit per-spool override; don't inherit
  // the filament type default or saving would write a redundant override.
  coreWeight_g: props.spool?.coreWeight_g ?? null,
  nfcTagId: props.spool?.nfcTagId ?? props.defaults.nfcTagId ?? "",
  orderStatus: props.spool?.orderStatus || "IN_STOCK",
  notes: props.spool?.notes || "",
});

// Effective core weight for this spool (per-spool override or filament type default)
const effectiveCoreWeight = computed(
  () =>
    formData.coreWeight_g ?? props.spool?.filamentType?.spoolWeight_g ?? 200,
);

const printersWithHolders = computed(() =>
  printerStore.printers.filter((p) =>
    (p.spoolHolders ?? []).some((h) => h.assignmentType === "PRINTER"),
  ),
);

const selectedPrinterData = computed(() =>
  printersWithHolders.value.find((p) => p.printerId === selectedPrinterId.value) ?? null,
);

const selectedPrinterHolders = computed(() =>
  (selectedPrinterData.value?.spoolHolders ?? [])
    .filter((h) => h.assignmentType === "PRINTER")
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1)),
);

const selectedHolderInfo = computed(() =>
  (selectedPrinterData.value?.spoolHolders ?? []).find(
    (h) => h.spoolHolderId === selectedStageHolderId.value,
  ) ?? null,
);

async function handleStage() {
  if (!selectedStageHolderId.value || !props.spool) return;
  staging.value = true;
  stagedSuccess.value = null;
  try {
    await printerStore.stageSpool(selectedStageHolderId.value, props.spool.spoolId);
    stagedSuccess.value = selectedPrinterData.value?.name ?? "printer";
    selectedStageHolderId.value = null;
    setTimeout(() => { stagedSuccess.value = null; }, 4000);
  } finally {
    staging.value = false;
  }
}

// Compute filament type reorder threshold in grams
const filamentTypeReorderThreshold_g = computed(() => {
  const val = reorderThresholdInput.value;
  if (val === null || val === undefined || val === "") return null;
  if (reorderUnit.value === "g") return val;
  if (reorderUnit.value === "kg") return val * 1000;
  if (reorderUnit.value === "spools")
    return val * (formData.initialWeight_g || 1000);
  return null;
});

onMounted(async () => {
  // Always fetch devices + holders so the scale works in both edit and create mode
  const [brandsResult] = await Promise.all([
    filamentTypeStore.fetchBrands(),
    locationStore.fetchLocations(),
    esp32Store.fetchDevices(),
    spoolHolderStore.fetchSpoolHolders(),
    printerStore.fetchPrinters(),
  ]);
  brands.value = brandsResult;
  brandsLoading.value = false;

  // Restore saved scale preference — auto-show if a default station is configured
  const savedId = authStore.preferences.ingestStationId;
  const savedMode = authStore.preferences.useIngestMode;
  const defaultScaleId = authStore.preferences.defaultScaleId;
  const preferredId = savedId || defaultScaleId;
  if (ingestHolders.value.length > 0 && (preferredId || savedMode)) {
    showIngest.value = true;
    const matchedHolder = preferredId && ingestHolders.value.find((h) => h.spoolHolderId === preferredId);
    if (matchedHolder) selectedIngestId.value = preferredId;
  }

  // Edit mode: no cascading dropdowns needed
  if (props.spool) return;

  // Create mode: no pre-population needed
});

async function loadVariants(materialName) {
  await filamentTypeStore.fetchFilamentTypes({
    brand: selectedBrand.value,
    material: selectedMaterialType.value,
    name: materialName,
  });
  filteredFilamentTypes.value = filamentTypeStore.filamentTypes;
}

function isSelected(variant) {
  if (!selectedVariant.value) return false;
  // Two custom types can share a colour; their ids tell them apart.
  if (selectedVariant.value.filamentTypeId || variant.filamentTypeId) {
    return selectedVariant.value.filamentTypeId === variant.filamentTypeId;
  }
  return (
    selectedVariant.value.color === variant.color &&
    selectedVariant.value.colorHex === variant.colorHex
  );
}

function selectVariant(variant) {
  selectedVariant.value = variant;
  formData.filamentTypeId = variant.filamentTypeId || null;
  formData.initialWeight_g = 1000;
  formData.currentWeight_g = 1000;
  initialWeightLocked.value = true;
  spoolCoreWeight.value = variant.spoolWeight_g ?? 200;
}

async function onBrandChange() {
  selectedMaterialType.value = "";
  selectedMaterial.value = "";
  selectedVariant.value = null;
  formData.filamentTypeId = "";
  initialWeightLocked.value = false;
  materialTypesLoading.value = true;
  materialTypes.value = await filamentTypeStore.fetchMaterialTypes(
    selectedBrand.value,
  );
  materialTypesLoading.value = false;
  materials.value = [];
  filteredFilamentTypes.value = [];
}

async function onMaterialTypeChange() {
  selectedMaterial.value = "";
  selectedVariant.value = null;
  formData.filamentTypeId = "";
  initialWeightLocked.value = false;
  materialsLoading.value = true;
  materials.value = await filamentTypeStore.fetchMaterials(
    selectedBrand.value,
    selectedMaterialType.value,
  );
  materialsLoading.value = false;
  filteredFilamentTypes.value = [];
}

async function onMaterialChange(material) {
  selectedVariant.value = null;
  formData.filamentTypeId = "";
  initialWeightLocked.value = false;
  filteredFilamentTypes.value = [];
  await loadVariants(material);
}

async function handleSubmit() {
  // Create mode needs a colour picked (Enter in a field also submits).
  if (!props.spool && !selectedVariant.value) return;
  saving.value = true;
  try {
    if (props.spool) {
      // Edit: only send weight, location, nfcTagId, coreWeight_g
      const payload = {
        currentWeight_g: formData.currentWeight_g,
        coreWeight_g: formData.coreWeight_g ?? null,
        nfcTagId: formData.nfcTagId || null,
        storageLocationId: storageLocationId.value ?? null,
      };
      const updated = await spoolStore.updateSpool(
        props.spool.spoolId,
        payload,
      );
      emit("saved", updated);
    } else {
      // Create: full payload
      const payload = { ...formData };
      if (!payload.filamentTypeId && selectedVariant.value) {
        payload.filamentTypeData = {
          ...selectedVariant.value,
          spoolWeight_g: spoolCoreWeight.value,
        };
      }
      payload.filamentTypeSpoolWeight_g = spoolCoreWeight.value;
      payload.coreWeight_g = spoolCoreWeight.value;
      payload.filamentTypeReorderThreshold_g =
        filamentTypeReorderThreshold_g.value;
      payload.storageLocationId = storageLocationId.value ?? null;
      const created = await spoolStore.createSpool(payload);
      emit("saved", created);
    }
  } finally {
    saving.value = false;
  }
}
</script>

<style scoped>
.color-swatch {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  cursor: pointer;
  border: 2px solid rgba(0, 0, 0, 0.12);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  transition: transform 0.15s;
}

.color-swatch:hover {
  transform: scale(1.15);
}

.color-swatch--active {
  border-color: rgba(255, 255, 255, 0.9);
  box-shadow: 0 0 0 2px rgba(0, 0, 0, 0.5);
}

.edit-section-label {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: rgba(var(--v-theme-on-surface), 0.5);
}

.stage-printer-card {
  background: rgba(var(--v-theme-surface-variant), 0.4);
  border-radius: 10px;
  overflow: hidden;
}

.stage-printer-header {
  border-radius: 10px 10px 0 0;
}

.stage-holder-slot {
  background: rgba(var(--v-theme-surface), 0.6);
  border-radius: 8px;
  border: 1.5px dashed rgba(var(--v-border-color), 0.3);
  cursor: pointer;
  overflow: hidden;
  transition:
    border-color 0.15s,
    background-color 0.15s;
}

.stage-holder-slot:hover {
  border-color: rgba(var(--v-theme-primary), 0.4);
  background: rgba(var(--v-theme-primary), 0.04);
}

.stage-holder-slot--selected {
  border-style: solid;
  border-color: rgb(var(--v-theme-primary));
  background: rgba(var(--v-theme-primary), 0.06);
}

.spool-mini {
  display: flex;
  align-items: stretch;
  background: rgb(var(--v-theme-surface));
  border-radius: 6px;
  overflow: hidden;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
}

.spool-mini-accent {
  width: 4px;
  flex-shrink: 0;
}
</style>
