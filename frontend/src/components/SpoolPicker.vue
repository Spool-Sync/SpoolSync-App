<template>
  <div class="spool-picker">
    <!-- Search -->
    <v-text-field
      v-model="search"
      placeholder="Search spool (brand, name, material, color)…"
      prepend-inner-icon="mdi-magnify"
      variant="outlined"
      density="compact"
      hide-details
      clearable
      autofocus
      class="mb-2"
    />

    <!-- Filter chips: brand + material -->
    <div v-if="brandOptions.length" class="d-flex flex-wrap ga-1 mb-2">
      <v-chip
        v-for="b in brandOptions"
        :key="`brand-${b}`"
        size="small"
        :variant="brandFilter === b ? 'flat' : 'outlined'"
        :color="brandFilter === b ? 'primary' : undefined"
        @click="brandFilter = brandFilter === b ? null : b"
      >
        {{ b }}
      </v-chip>
    </div>
    <div v-if="materialOptions.length" class="d-flex flex-wrap ga-1 mb-3">
      <v-chip
        v-for="m in materialOptions"
        :key="`mat-${m}`"
        size="x-small"
        :variant="materialFilter === m ? 'flat' : 'tonal'"
        :color="materialFilter === m ? 'secondary' : undefined"
        @click="materialFilter = materialFilter === m ? null : m"
      >
        {{ m }}
      </v-chip>
    </div>

    <!-- Empty -->
    <div
      v-if="!filtered.length"
      class="text-center text-medium-emphasis py-6"
    >
      <v-icon size="32" class="mb-1">mdi-tray-remove</v-icon>
      <div class="text-body-2">
        {{ spools.length ? "No spool matches your filters" : "No spools available" }}
      </div>
    </div>

    <!-- Results -->
    <v-list v-else class="spool-list py-0" density="compact" bg-color="transparent">
      <v-list-item
        v-for="s in filtered"
        :key="s.spoolId"
        rounded="lg"
        class="mb-1 spool-row"
        :class="{ 'spool-row--active': modelValue === s.spoolId }"
        @click="select(s)"
      >
        <template #prepend>
          <div
            class="swatch"
            :class="{ 'swatch--unknown': !s.filamentType?.colorHex }"
            :style="{ background: s.filamentType?.colorHex || undefined }"
          />
        </template>

        <v-list-item-title class="text-body-2 font-weight-medium">
          {{ s.filamentType?.brand }} {{ s.filamentType?.name }}
        </v-list-item-title>
        <v-list-item-subtitle class="d-flex align-center flex-wrap ga-1 mt-1">
          <v-chip v-if="s.filamentType?.material" size="x-small" variant="tonal">
            {{ s.filamentType.material }}
          </v-chip>
          <v-chip v-if="s.filamentType?.color" size="x-small" variant="tonal">
            {{ s.filamentType.color }}
          </v-chip>
          <span class="text-caption text-medium-emphasis">
            {{ Math.round(s.currentWeight_g ?? 0) }}g
          </span>
          <v-chip
            v-if="locationLabel(s)"
            size="x-small"
            variant="text"
            :prepend-icon="locationIcon(s)"
            class="px-1"
          >
            {{ locationLabel(s) }}
          </v-chip>
          <v-chip
            v-if="s.status === 'SPENT'"
            size="x-small"
            variant="tonal"
            color="warning"
          >
            Spent
          </v-chip>
        </v-list-item-subtitle>

        <template #append>
          <v-icon v-if="modelValue === s.spoolId" color="primary">mdi-check-circle</v-icon>
        </template>
      </v-list-item>
    </v-list>
  </div>
</template>

<script setup>
import { ref, computed, watch } from "vue";

const props = defineProps({
  // Raw spool objects (filamentType, currentWeight_g, status, location, …)
  spools: { type: Array, default: () => [] },
  // Selected spoolId (or null)
  modelValue: { type: String, default: null },
});
const emit = defineEmits(["update:modelValue"]);

const search = ref("");
const brandFilter = ref(null);
const materialFilter = ref(null);

const brandOptions = computed(() =>
  [...new Set(props.spools.map((s) => s.filamentType?.brand).filter(Boolean))].sort(
    (a, b) => a.localeCompare(b),
  ),
);

const materialOptions = computed(() => {
  const pool = brandFilter.value
    ? props.spools.filter((s) => s.filamentType?.brand === brandFilter.value)
    : props.spools;
  return [...new Set(pool.map((s) => s.filamentType?.material).filter(Boolean))].sort(
    (a, b) => a.localeCompare(b),
  );
});

// Drop a material filter that no longer applies after a brand change.
watch(brandFilter, () => {
  if (materialFilter.value && !materialOptions.value.includes(materialFilter.value)) {
    materialFilter.value = null;
  }
});

const filtered = computed(() => {
  const q = (search.value || "").trim().toLowerCase();
  return props.spools.filter((s) => {
    const ft = s.filamentType || {};
    if (brandFilter.value && ft.brand !== brandFilter.value) return false;
    if (materialFilter.value && ft.material !== materialFilter.value) return false;
    if (q) {
      const hay = `${ft.brand || ""} ${ft.name || ""} ${ft.material || ""} ${ft.color || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
});

function locationLabel(s) {
  return (
    s.spoolHolder?.attachedPrinter?.name ||
    s.storageLocations?.[0]?.storageLocation?.name ||
    null
  );
}

function locationIcon(s) {
  return s.spoolHolder?.attachedPrinter ? "mdi-printer-3d" : "mdi-package-variant";
}

function select(s) {
  emit("update:modelValue", props.modelValue === s.spoolId ? null : s.spoolId);
}
</script>

<style scoped>
.swatch {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  flex-shrink: 0;
  border: 2px solid rgba(255, 255, 255, 0.15);
}
/* Rainbow ring when the spool's colour is unknown */
.swatch--unknown {
  background: conic-gradient(
    red, orange, yellow, lime, cyan, blue, magenta, red
  );
}

.spool-list {
  max-height: 340px;
  overflow-y: auto;
}

.spool-row {
  border: 1px solid rgba(var(--v-border-color), 0.18);
  transition: background 0.12s, border-color 0.12s;
}
.spool-row:hover {
  background: rgba(var(--v-theme-on-surface), 0.04);
}
.spool-row--active {
  border-color: rgb(var(--v-theme-primary));
  background: rgba(var(--v-theme-primary), 0.08);
}
</style>
