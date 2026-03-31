<template>
  <v-card rounded="xl" :title="editing ? 'Edit Custom Filament' : 'New Custom Filament'">
    <v-card-text class="pt-2">
      <v-row dense>
        <!-- Brand -->
        <v-col cols="12" sm="6">
          <v-combobox
            v-model="form.brand"
            :items="existingBrands"
            label="Brand *"
            variant="outlined"
            density="compact"
            clearable
            hint="Pick an existing brand or type a new one"
            persistent-hint
          />
        </v-col>

        <!-- Name -->
        <v-col cols="12" sm="6">
          <v-text-field
            v-model="form.name"
            label="Filament Name *"
            variant="outlined"
            density="compact"
            placeholder="e.g. Galaxy Black"
          />
        </v-col>

        <!-- Material -->
        <v-col cols="12" sm="6">
          <v-combobox
            v-model="form.material"
            :items="COMMON_MATERIALS"
            label="Material *"
            variant="outlined"
            density="compact"
            hint="Pick a common material or type a custom one"
            persistent-hint
          />
        </v-col>

        <!-- Diameter -->
        <v-col cols="12" sm="6">
          <v-text-field
            v-model.number="form.diameter_mm"
            label="Diameter (mm)"
            variant="outlined"
            density="compact"
            type="number"
            min="0.1"
            step="0.05"
          />
        </v-col>

        <!-- Color name -->
        <v-col cols="12" sm="6">
          <v-text-field
            v-model="form.color"
            label="Color Name"
            variant="outlined"
            density="compact"
            placeholder="e.g. Galaxy Black"
            hint="Human-readable color label"
            persistent-hint
          />
        </v-col>

        <!-- Color hex -->
        <v-col cols="12" sm="6">
          <v-text-field
            v-model="form.colorHex"
            label="Color Hex"
            variant="outlined"
            density="compact"
            placeholder="#1a1a2e"
            :rules="[v => !v || /^#[0-9a-fA-F]{3,6}$/.test(v) || 'Must be a valid hex color']"
          >
            <template #prepend-inner>
              <div
                class="rounded mr-1"
                style="width:20px;height:20px;border:1px solid rgba(0,0,0,.2);flex-shrink:0"
                :style="{ background: validHex ? form.colorHex : '#aaa' }"
              />
            </template>
          </v-text-field>
        </v-col>

        <!-- Spool weight tare -->
        <v-col cols="12" sm="6">
          <v-text-field
            v-model.number="form.spoolWeight_g"
            label="Empty Spool Weight (g)"
            variant="outlined"
            density="compact"
            type="number"
            min="0"
            hint="Weight of the empty spool (tare)"
            persistent-hint
          />
        </v-col>

        <!-- Density -->
        <v-col cols="12" sm="6">
          <v-text-field
            v-model.number="form.density_g_cm3"
            label="Density (g/cm³)"
            variant="outlined"
            density="compact"
            type="number"
            min="0"
            step="0.01"
          />
        </v-col>

        <!-- Nozzle temp range -->
        <v-col cols="6" sm="3">
          <v-text-field
            v-model.number="form.nozzleTempMin"
            label="Nozzle Min (°C)"
            variant="outlined"
            density="compact"
            type="number"
            min="0"
          />
        </v-col>
        <v-col cols="6" sm="3">
          <v-text-field
            v-model.number="form.nozzleTempMax"
            label="Nozzle Max (°C)"
            variant="outlined"
            density="compact"
            type="number"
            min="0"
          />
        </v-col>

        <!-- Bed temp range -->
        <v-col cols="6" sm="3">
          <v-text-field
            v-model.number="form.bedTempMin"
            label="Bed Min (°C)"
            variant="outlined"
            density="compact"
            type="number"
            min="0"
          />
        </v-col>
        <v-col cols="6" sm="3">
          <v-text-field
            v-model.number="form.bedTempMax"
            label="Bed Max (°C)"
            variant="outlined"
            density="compact"
            type="number"
            min="0"
          />
        </v-col>

        <!-- Reorder threshold -->
        <v-col cols="12" sm="6">
          <v-text-field
            v-model.number="form.reorderThreshold_g"
            label="Reorder Threshold (g)"
            variant="outlined"
            density="compact"
            type="number"
            min="0"
            hint="Alert when remaining filament drops below this"
            persistent-hint
          />
        </v-col>
      </v-row>
    </v-card-text>

    <v-card-actions class="pa-4 pt-0">
      <v-spacer />
      <v-btn @click="$emit('cancel')">Cancel</v-btn>
      <v-btn
        color="primary"
        :loading="saving"
        :disabled="!form.brand || !form.name || !form.material"
        @click="save"
      >
        {{ editing ? 'Save' : 'Create' }}
      </v-btn>
    </v-card-actions>
  </v-card>
</template>

<script setup>
import { ref, reactive, computed, watch, onMounted } from 'vue';
import { useFilamentTypeStore } from '@/store/filamentTypes';
import { useUiStore } from '@/store/ui';

const props = defineProps({
  filamentType: { type: Object, default: null },
});
const emit = defineEmits(['saved', 'cancel']);

const ftStore = useFilamentTypeStore();
const uiStore = useUiStore();

const COMMON_MATERIALS = ['PLA', 'PETG', 'ABS', 'ASA', 'TPU', 'NYLON', 'PC', 'HIPS', 'PVA', 'PA-CF', 'PETG-CF', 'PLA-CF'];

const editing = computed(() => !!props.filamentType);
const saving = ref(false);
const existingBrands = ref([]);

const form = reactive({
  brand: '',
  name: '',
  material: '',
  color: '',
  colorHex: '',
  diameter_mm: 1.75,
  density_g_cm3: null,
  spoolWeight_g: 200,
  nozzleTempMin: null,
  nozzleTempMax: null,
  bedTempMin: null,
  bedTempMax: null,
  reorderThreshold_g: null,
});

const validHex = computed(() => form.colorHex && /^#[0-9a-fA-F]{3,6}$/.test(form.colorHex));

watch(() => props.filamentType, (ft) => {
  if (ft) {
    Object.assign(form, {
      brand: ft.brand ?? '',
      name: ft.name ?? '',
      material: ft.material ?? '',
      color: ft.color ?? '',
      colorHex: ft.colorHex ?? '',
      diameter_mm: ft.diameter_mm ?? 1.75,
      density_g_cm3: ft.density_g_cm3 ?? null,
      spoolWeight_g: ft.spoolWeight_g ?? 200,
      nozzleTempMin: ft.nozzleTempMin ?? null,
      nozzleTempMax: ft.nozzleTempMax ?? null,
      bedTempMin: ft.bedTempMin ?? null,
      bedTempMax: ft.bedTempMax ?? null,
      reorderThreshold_g: ft.reorderThreshold_g ?? null,
    });
  }
}, { immediate: true });

onMounted(async () => {
  // Load existing custom brands for suggestions
  try {
    const all = await ftStore.fetchBrands();
    existingBrands.value = all;
  } catch { /* ignore */ }
});

async function save() {
  saving.value = true;
  try {
    const payload = {
      brand: form.brand || null,
      name: form.name || null,
      material: form.material || null,
      color: form.color || null,
      colorHex: validHex.value ? form.colorHex : null,
      diameter_mm: form.diameter_mm || 1.75,
      density_g_cm3: form.density_g_cm3 || null,
      spoolWeight_g: form.spoolWeight_g || null,
      nozzleTempMin: form.nozzleTempMin || null,
      nozzleTempMax: form.nozzleTempMax || null,
      bedTempMin: form.bedTempMin || null,
      bedTempMax: form.bedTempMax || null,
      reorderThreshold_g: form.reorderThreshold_g || null,
      custom: true,
    };

    let result;
    if (editing.value) {
      result = await ftStore.updateFilamentType(props.filamentType.filamentTypeId, payload);
      uiStore.notify({ message: 'Filament type updated', type: 'success' });
    } else {
      result = await ftStore.createFilamentType(payload);
      uiStore.notify({ message: 'Custom filament type created', type: 'success' });
    }
    emit('saved', result);
  } catch (err) {
    uiStore.notify({ message: err.response?.data?.error || 'Failed to save filament type', type: 'error' });
  } finally {
    saving.value = false;
  }
}
</script>
