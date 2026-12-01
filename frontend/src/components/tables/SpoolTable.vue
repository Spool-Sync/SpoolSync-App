<template>
  <v-data-table-server
    :headers="headers"
    :items="spools"
    :items-length="total"
    :loading="loading"
    :items-per-page="itemsPerPage"
    :items-per-page-options="perPageOptions"
    :page="page"
    :group-by="tableGroupBy"
    :sort-by="tableSortBy"
    :row-props="rowProps"
    rounded="xl"
    hover
    @update:options="onOptions"
    @click:row="(_event, { item }) => $emit('edit', item)"
  >
    <template #group-header="{ item, columns, toggleGroup, isGroupOpen }">
      <tr class="cursor-pointer" @click="toggleGroup(item)">
        <td :colspan="columns.length" class="bg-surface-variant">
          <div class="d-flex align-center ga-2 py-1">
            <v-icon size="18" color="medium-emphasis">{{
              isGroupOpen(item) ? "mdi-chevron-down" : "mdi-chevron-right"
            }}</v-icon>
            <v-chip
              size="small"
              variant="tonal"
              label
              :color="props.groupBy === 'material' && item.value ? materialColor(item.value) : undefined"
            >{{ item.value }}</v-chip>
            <span class="text-caption text-medium-emphasis"
              >{{ item.items.length }} spool{{
                item.items.length === 1 ? "" : "s"
              }}</span
            >
          </div>
        </td>
      </tr>
    </template>
    <template #item.filament="{ item }">
      <div class="d-flex align-center">
        <v-tooltip
          :text="
            item.filamentType?.color ||
            item.filamentType?.material ||
            'No color'
          "
          location="top"
        >
          <template #activator="{ props: tip }">
            <v-avatar
              v-bind="tip"
              size="20"
              :style="{
                backgroundColor: item.filamentType?.colorHex || '#aaa',
              }"
              class="mr-2 flex-shrink-0"
            />
          </template>
        </v-tooltip>
        <div style="min-width: 0">
          <div class="d-flex align-center ga-1 text-body-2">
            <span class="text-truncate"
              >{{ item.filamentType?.brand }}
              {{ item.filamentType?.name }}</span
            >
            <v-chip
              v-if="item.status === 'SPENT'"
              size="x-small"
              color="error"
              variant="tonal"
              >Spent</v-chip
            >
          </div>
          <v-chip
            v-if="item.filamentType?.color"
            class="ml-2"
            size="x-small"
            variant="tonal"
            :color="item.filamentType?.colorHex || '#aaa'"
            >{{ item.filamentType?.color }}</v-chip
          >
        </div>
      </div>
    </template>

    <template #item.material="{ item }">
      <v-chip
        v-if="item.filamentType?.material"
        size="x-small"
        variant="tonal"
        :color="materialColor(item.filamentType.material)"
      >
        {{ item.filamentType.material }}
      </v-chip>
      <span v-else class="text-medium-emphasis">—</span>
    </template>

    <template #item.weight="{ item }">
      <div>
        <span class="font-weight-medium"
          >{{
            Math.round(
              Math.max(
                0,
                item.currentWeight_g -
                  (item.filamentType?.spoolWeight_g ?? 200),
              ),
            )
          }}g</span
        >
        <v-progress-linear
          :model-value="netWeightPct(item)"
          :color="weightColor(item)"
          height="4"
          rounded
          class="mt-1"
          style="max-width: 100px"
        />
      </div>
    </template>

    <template #item.orderStatus="{ item }">
      <v-chip
        :color="spoolStatusColor(item.orderStatus)"
        size="small"
        variant="tonal"
      >
        {{ item.orderStatus.replace(/_/g, " ") }}
      </v-chip>
    </template>

    <template #item.location="{ item }">
      <v-chip
        v-if="item.spoolHolder?.attachedPrinter"
        size="small"
        variant="tonal"
        color="primary"
        prepend-icon="mdi-printer-3d"
      >
        {{ item.spoolHolder.attachedPrinter.name }}
      </v-chip>
      <v-chip
        v-else-if="item.storageLocations?.[0]?.storageLocation"
        size="small"
        variant="tonal"
        prepend-icon="mdi-package-variant"
      >
        {{ item.storageLocations[0].storageLocation.name }}
      </v-chip>
      <span v-else class="text-medium-emphasis">—</span>
    </template>

    <template #item.nfcTagId="{ item }">
      <div v-if="item.nfcTagId" class="d-flex align-center ga-2">
        <v-tooltip :text="tagFormatInfo(item).hint" location="top">
          <template #activator="{ props: tip }">
            <v-chip
              v-bind="tip"
              size="x-small"
              variant="tonal"
              label
              :color="tagFormatInfo(item).color"
              :prepend-icon="tagFormatInfo(item).icon"
            >{{ tagFormatInfo(item).label }}</v-chip>
          </template>
        </v-tooltip>
        <span class="text-caption text-medium-emphasis font-monospace">{{ item.nfcTagId }}</span>
      </div>
      <span v-else class="text-medium-emphasis">—</span>
    </template>

    <template #item.actions="{ item }">
      <v-tooltip
        v-if="item.status !== 'SPENT'"
        location="top"
        text="Mark as spent"
      >
        <template #activator="{ props: tip }">
          <v-btn
            v-bind="tip"
            icon="mdi-archive-arrow-down"
            size="small"
            variant="text"
            color="warning"
            @click.stop="$emit('mark-spent', item.spoolId)"
          />
        </template>
      </v-tooltip>
      <v-tooltip v-else location="top" text="Refill spool">
        <template #activator="{ props: tip }">
          <v-btn
            v-bind="tip"
            icon="mdi-recycle"
            size="small"
            variant="text"
            color="success"
            @click.stop="$emit('refill', item.spoolId)"
          />
        </template>
      </v-tooltip>
      <v-btn
        icon="mdi-information-outline"
        size="small"
        variant="text"
        @click.stop="uiStore.openSpoolDetail(item.spoolId)"
      />
      <v-btn
        icon="mdi-delete"
        size="small"
        variant="text"
        color="error"
        @click.stop="$emit('delete', item.spoolId)"
      />
    </template>
  </v-data-table-server>
</template>

<script setup>
import { computed } from "vue";
import { useDisplay } from "vuetify";
import { spoolStatusColor } from "@/utils/spoolStatus";
import { useUiStore } from "@/store/ui";

const uiStore = useUiStore();

const props = defineProps({
  spools: { type: Array, default: () => [] },
  loading: { type: Boolean, default: false },
  total: { type: Number, default: 0 },
  page: { type: Number, default: 1 },
  itemsPerPage: { type: Number, default: 25 },
  groupBy: { type: String, default: "none" },
  // Server-side sort (backend sortBy keys: brand, material, weight,
  // orderStatus, nfcTagId, createdAt, hue). Headers whose key matches show
  // the indicator; createdAt/hue have no column.
  // Only the paged spools list sorts on the server; other users pass a plain
  // list and get fixed headers.
  sortable: { type: Boolean, default: false },
  sortBy: { type: String, default: null },
  sortOrder: { type: String, default: "desc" },
  draggable: { type: Boolean, default: false },
  dragSpoolId: { type: String, default: null },
});
const emit = defineEmits([
  "edit",
  "delete",
  "mark-spent",
  "refill",
  "update:options",
  "spool-dragstart",
  "spool-dragend",
]);

const { smAndDown } = useDisplay();
const perPageOptions = [10, 25, 50, 100];

const headers = computed(() => [
  { title: "Filament", key: "filament", sortable: props.sortable },
  { title: "Material", key: "material", sortable: props.sortable },
  { title: "Weight", key: "weight", sortable: props.sortable },
  { title: "Status", key: "orderStatus", sortable: props.sortable },
  ...(!smAndDown.value
    ? [
        { title: "Location", key: "location", sortable: false },
        { title: "NFC Tag", key: "nfcTagId", sortable: props.sortable },
      ]
    : []),
  { title: "Actions", key: "actions", sortable: false, align: "end" },
]);

// Column key <-> backend sortBy key. Filament sorts by brand, then name.
const COLUMN_TO_SORT = { filament: "brand", material: "material", weight: "weight", orderStatus: "orderStatus", nfcTagId: "nfcTagId" };
const SORT_TO_COLUMN = Object.fromEntries(Object.entries(COLUMN_TO_SORT).map(([c, s]) => [s, c]));

const tableSortBy = computed(() => {
  const column = SORT_TO_COLUMN[props.sortBy];
  return column ? [{ key: column, order: props.sortOrder === "asc" ? "asc" : "desc" }] : [];
});

// Map groupBy preference to Vuetify group-by config
const tableGroupBy = computed(() => {
  if (props.groupBy === "material")
    return [{ key: "filamentType.material", order: "asc" }];
  if (props.groupBy === "brand")
    return [{ key: "filamentType.brand", order: "asc" }];
  return [];
});

function rowProps({ item }) {
  const spent = item.status === "SPENT";
  const dragging = props.draggable && props.dragSpoolId === item.spoolId;
  return {
    ...(spent && { style: "opacity: 0.6" }),
    ...(dragging && { class: "spool-row--dragging" }),
    ...(props.draggable && {
      draggable: true,
      onDragstart: (event) => {
        event.dataTransfer.effectAllowed = "move";
        emit("spool-dragstart", { spool: item });
      },
      onDragend: () => emit("spool-dragend"),
    }),
  };
}

function onOptions({ page, itemsPerPage, sortBy }) {
  // Vuetify may prepend the group-by keys to sortBy; only real columns count.
  const sort = sortBy?.find((s) => COLUMN_TO_SORT[s.key]);
  emit("update:options", {
    page,
    itemsPerPage,
    sortBy: sort ? COLUMN_TO_SORT[sort.key] : null,
    sortOrder: sort?.order ?? null,
  });
}

const TAG_FORMATS = {
  OPENPRINTTAG: { label: "OpenPrintTag", icon: "mdi-tag-text", color: "primary", hint: "Carries OpenPrintTag filament data" },
  NFC: { label: "NFC", icon: "mdi-nfc-variant", color: undefined, hint: "Plain NFC tag, identified by its chip UID" },
  UNKNOWN: { label: "NFC", icon: "mdi-help-circle-outline", color: undefined, hint: "Tag format not recorded — re-link or rescan the tag to detect it" },
};
function tagFormatInfo(spool) {
  return TAG_FORMATS[spool.nfcTagFormat] ?? TAG_FORMATS.UNKNOWN;
}

function materialColor(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = str.charCodeAt(i) + ((hash << 5) - hash);
    hash |= 0;
  }
  const hue = Math.abs(hash) % 360;
  // hsl → hex so Vuetify's tonal variant can derive bg + text correctly
  const s = 0.65, l = 0.5;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => {
    const k = (n + hue / 30) % 12;
    const c = l - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
    return Math.round(255 * c).toString(16).padStart(2, "0");
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

function netWeightPct(spool) {
  const sw = spool.filamentType?.spoolWeight_g ?? 200;
  const net = Math.max(0, spool.currentWeight_g - sw);
  const init = Math.max(0, spool.initialWeight_g - sw);
  return init > 0 ? (net / init) * 100 : 0;
}

function weightColor(spool) {
  if (spool.status === "SPENT") return "error";
  const pct = netWeightPct(spool);
  if (pct > 50) return "success";
  if (pct > 20) return "warning";
  return "error";
}
</script>

<style scoped>
:deep(.spool-row--dragging) {
  opacity: 0.4;
  cursor: grabbing;
}
</style>
