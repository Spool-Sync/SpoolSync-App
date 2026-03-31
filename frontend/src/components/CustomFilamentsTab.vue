<template>
  <div>
    <!-- Toolbar -->
    <div class="d-flex align-center mb-4 flex-wrap ga-2">
      <v-text-field
        v-model="search"
        label="Search custom filaments…"
        prepend-inner-icon="mdi-magnify"
        variant="outlined"
        density="compact"
        clearable
        hide-details
        style="max-width: 300px"
      />
      <v-spacer />
      <v-btn
        color="primary"
        prepend-icon="mdi-plus"
        @click="openCreate"
      >
        Add Custom Filament
      </v-btn>
    </div>

    <!-- Empty state -->
    <div v-if="!loading && !filtered.length" class="text-center py-12 text-medium-emphasis">
      <v-icon size="64" class="mb-3">mdi-flask-empty-outline</v-icon>
      <div class="text-body-1">No custom filament types yet.</div>
      <div class="text-body-2 mt-1">Click <strong>Add Custom Filament</strong> to create your own brands and types.</div>
    </div>

    <!-- Grouped by brand -->
    <template v-else>
      <v-card
        v-for="(group, brand) in groupedByBrand"
        :key="brand"
        rounded="xl"
        class="mb-4"
      >
        <v-card-title class="pa-4 pb-2 d-flex align-center ga-2">
          <v-icon color="primary">mdi-factory</v-icon>
          <span>{{ brand }}</span>
          <v-chip size="x-small" variant="tonal" class="ml-1">
            {{ group.length }}
          </v-chip>
        </v-card-title>

        <v-table density="compact">
          <thead>
            <tr>
              <th>Name</th>
              <th>Material</th>
              <th>Color</th>
              <th>Diameter</th>
              <th>Nozzle Temp</th>
              <th>Bed Temp</th>
              <th class="text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="ft in group" :key="ft.filamentTypeId">
              <td class="text-body-2 font-weight-medium">{{ ft.name }}</td>
              <td>
                <v-chip v-if="ft.material" size="x-small" variant="tonal" :color="materialColor(ft.material)">
                  {{ ft.material }}
                </v-chip>
                <span v-else class="text-medium-emphasis">—</span>
              </td>
              <td>
                <div v-if="ft.color || ft.colorHex" class="d-flex align-center ga-1">
                  <div
                    v-if="ft.colorHex"
                    class="rounded-circle"
                    :style="{ width: '14px', height: '14px', background: ft.colorHex, border: '1px solid rgba(0,0,0,.15)', flexShrink: 0 }"
                  />
                  <span class="text-body-2">{{ ft.color || ft.colorHex }}</span>
                </div>
                <span v-else class="text-medium-emphasis">—</span>
              </td>
              <td class="text-body-2">{{ ft.diameter_mm ? `${ft.diameter_mm} mm` : '—' }}</td>
              <td class="text-body-2">
                <span v-if="ft.nozzleTempMin || ft.nozzleTempMax">
                  {{ ft.nozzleTempMin ?? '?' }}–{{ ft.nozzleTempMax ?? '?' }} °C
                </span>
                <span v-else class="text-medium-emphasis">—</span>
              </td>
              <td class="text-body-2">
                <span v-if="ft.bedTempMin || ft.bedTempMax">
                  {{ ft.bedTempMin ?? '?' }}–{{ ft.bedTempMax ?? '?' }} °C
                </span>
                <span v-else class="text-medium-emphasis">—</span>
              </td>
              <td class="text-right">
                <v-btn
                  icon="mdi-pencil"
                  size="small"
                  variant="text"
                  @click="openEdit(ft)"
                />
                <v-btn
                  icon="mdi-delete"
                  size="small"
                  variant="text"
                  color="error"
                  @click="confirmDelete(ft)"
                />
              </td>
            </tr>
          </tbody>
        </v-table>
      </v-card>
    </template>

    <!-- Create / Edit dialog -->
    <v-dialog v-model="showDialog" max-width="700" scrollable>
      <CustomFilamentDialog
        :filament-type="editingFt"
        @saved="onSaved"
        @cancel="showDialog = false"
      />
    </v-dialog>

    <!-- Delete confirm dialog -->
    <v-dialog v-model="showDeleteConfirm" max-width="400" persistent>
      <v-card rounded="xl">
        <v-card-title class="pa-4 d-flex align-center ga-2">
          <v-icon color="error">mdi-delete</v-icon>
          Delete Filament Type
        </v-card-title>
        <v-card-text>
          Delete <strong>{{ deletingFt?.brand }} {{ deletingFt?.name }}</strong>?
          Any spools using this type will lose their filament type reference.
        </v-card-text>
        <v-card-actions class="pa-4 pt-0">
          <v-spacer />
          <v-btn @click="showDeleteConfirm = false">Cancel</v-btn>
          <v-btn color="error" :loading="deleting" @click="doDelete">Delete</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue';
import apiClient from '@/services/apiClient';
import { useFilamentTypeStore } from '@/store/filamentTypes';
import { useUiStore } from '@/store/ui';
import CustomFilamentDialog from '@/components/dialogs/CustomFilamentDialog.vue';

const ftStore = useFilamentTypeStore();
const uiStore = useUiStore();

const loading = ref(false);
const customTypes = ref([]);
const search = ref('');

const showDialog = ref(false);
const editingFt = ref(null);
const showDeleteConfirm = ref(false);
const deletingFt = ref(null);
const deleting = ref(false);

const filtered = computed(() => {
  const q = search.value?.toLowerCase() ?? '';
  if (!q) return customTypes.value;
  return customTypes.value.filter(ft =>
    [ft.brand, ft.name, ft.material, ft.color].some(s => s?.toLowerCase().includes(q))
  );
});

const groupedByBrand = computed(() => {
  const groups = {};
  for (const ft of filtered.value) {
    const brand = ft.brand || '(No Brand)';
    if (!groups[brand]) groups[brand] = [];
    groups[brand].push(ft);
  }
  return groups;
});

function materialColor(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = str.charCodeAt(i) + ((hash << 5) - hash);
    hash |= 0;
  }
  const hue = Math.abs(hash) % 360;
  const s = 0.65, l = 0.5;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => {
    const k = (n + hue / 30) % 12;
    const c = l - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
    return Math.round(255 * c).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

async function load() {
  loading.value = true;
  try {
    const { data } = await apiClient.get('/filament-types', { params: { custom: 'true' } });
    customTypes.value = data;
  } catch {
    uiStore.notify({ message: 'Failed to load custom filament types', type: 'error' });
  } finally {
    loading.value = false;
  }
}

function openCreate() {
  editingFt.value = null;
  showDialog.value = true;
}

function openEdit(ft) {
  editingFt.value = ft;
  showDialog.value = true;
}

function onSaved(result) {
  showDialog.value = false;
  // Refresh list
  const idx = customTypes.value.findIndex(f => f.filamentTypeId === result.filamentTypeId);
  if (idx !== -1) {
    customTypes.value[idx] = result;
  } else {
    customTypes.value.push(result);
  }
}

function confirmDelete(ft) {
  deletingFt.value = ft;
  showDeleteConfirm.value = true;
}

async function doDelete() {
  if (!deletingFt.value) return;
  deleting.value = true;
  try {
    await ftStore.deleteFilamentType(deletingFt.value.filamentTypeId);
    customTypes.value = customTypes.value.filter(f => f.filamentTypeId !== deletingFt.value.filamentTypeId);
    showDeleteConfirm.value = false;
    uiStore.notify({ message: 'Filament type deleted', type: 'success' });
  } catch {
    uiStore.notify({ message: 'Failed to delete filament type', type: 'error' });
  } finally {
    deleting.value = false;
  }
}

onMounted(load);
</script>
