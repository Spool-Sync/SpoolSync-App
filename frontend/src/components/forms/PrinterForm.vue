<template>
  <v-card rounded="xl">
    <v-card-title class="pa-4">{{ printer ? 'Edit Printer' : 'Add Printer' }}</v-card-title>
    <v-card-text>
      <v-form @submit.prevent="handleSubmit">
        <v-text-field
          v-model="formData.name"
          label="Printer Name"
          variant="outlined"
          density="compact"
          required
          class="mb-2"
        />

        <v-select
          v-model="formData.type"
          :items="integrationTypes"
          item-value="id"
          item-title="name"
          label="Printer Type / Integration"
          variant="outlined"
          density="compact"
          required
          class="mb-2"
          @update:model-value="onTypeChange"
        />

        <!-- Dynamic connection fields from integration config -->
        <template v-if="selectedIntegration?.connectionFields?.length">
          <v-text-field
            v-for="field in selectedIntegration.connectionFields"
            :key="field.key"
            v-model="formData.connectionDetails[field.key]"
            :label="field.label"
            :type="field.type === 'password' ? 'password' : 'text'"
            :placeholder="isSavedSecret(field.key) ? SAVED_PLACEHOLDER : field.placeholder"
            :hint="isSavedSecret(field.key) ? SAVED_HINT : field.hint"
            :persistent-hint="isSavedSecret(field.key) || !!field.hint"
            :persistent-placeholder="isSavedSecret(field.key)"
            :required="field.required && !isSavedSecret(field.key)"
            autocomplete="off"
            variant="outlined"
            density="compact"
            class="mb-2"
          />
        </template>

        <!-- Fallback for integrations without connection_fields -->
        <template v-else-if="formData.type">
          <v-text-field
            v-model="formData.connectionDetails.base_url"
            label="Base URL"
            placeholder="https://connect.prusa3d.com"
            variant="outlined"
            density="compact"
            class="mb-2"
          />
          <v-text-field
            v-model="formData.connectionDetails.apiKey"
            label="API Key"
            type="password"
            :placeholder="isSavedSecret('apiKey') ? SAVED_PLACEHOLDER : undefined"
            :hint="isSavedSecret('apiKey') ? SAVED_HINT : undefined"
            :persistent-hint="isSavedSecret('apiKey')"
            :persistent-placeholder="isSavedSecret('apiKey')"
            autocomplete="off"
            variant="outlined"
            density="compact"
            class="mb-2"
          />
        </template>

        <v-divider class="my-3" />

        <v-text-field
          v-model="formData.cameraUrl"
          label="Camera Stream URL (optional)"
          placeholder="rtsp://admin:password@192.168.1.100/stream"
          variant="outlined"
          density="compact"
          prepend-inner-icon="mdi-camera"
          :hint="cameraPasswordMasked ? 'The saved password is hidden. Keep ******** to keep it, or type the full URL to change it.' : undefined"
          :persistent-hint="cameraPasswordMasked"
          clearable
        />
      </v-form>
    </v-card-text>
    <v-card-actions class="pa-4 pt-0">
      <v-spacer />
      <v-btn @click="$emit('cancel')">Cancel</v-btn>
      <v-btn color="primary" :loading="saving" @click="handleSubmit">Save</v-btn>
    </v-card-actions>
  </v-card>
</template>

<script setup>
import { ref, reactive, computed, onMounted } from 'vue';
import { usePrinterStore } from '@/store/printers';
import apiClient from '@/services/apiClient';

const props = defineProps({
  printer: { type: Object, default: null },
});
const emit = defineEmits(['saved', 'cancel']);

const printerStore = usePrinterStore();
const saving = ref(false);
const integrationTypes = ref([]);

// Secrets in connectionDetails are write-only: the API never returns them,
// only their names in connectionDetails.secretFieldsSet. A saved secret shows
// as an empty input; leaving it blank keeps the stored value on the server.
const SAVED_PLACEHOLDER = 'Saved — leave blank to keep';
const SAVED_HINT = 'A value is saved. Type a new one to replace it.';
const { secretFieldsSet = [], ...initialDetails } = props.printer?.connectionDetails || {};
const savedSecrets = new Set(props.printer ? secretFieldsSet : []);

const formData = reactive({
  name: props.printer?.name || '',
  type: props.printer?.type || '',
  connectionDetails: { ...initialDetails },
  cameraUrl: props.printer?.cameraUrl || '',
});

function isSavedSecret(key) {
  return savedSecrets.has(key) && !formData.connectionDetails[key];
}

const cameraPasswordMasked = computed(() => (formData.cameraUrl || '').includes(':********@'));

// Send a secret only when the user typed one.
function buildPayload() {
  const connectionDetails = {};
  for (const [key, value] of Object.entries(formData.connectionDetails)) {
    if (key === 'secretFieldsSet') continue;
    if (savedSecrets.has(key) && (value === '' || value == null)) continue;
    connectionDetails[key] = value;
  }
  return { ...formData, connectionDetails };
}

const selectedIntegration = computed(() =>
  integrationTypes.value.find((t) => t.id === formData.type) || null,
);

function onTypeChange() {
  // Preserve existing keys, just reset to empty for new type selection when not editing
  if (!props.printer) {
    formData.connectionDetails = {};
  }
}

onMounted(async () => {
  const { data } = await apiClient.get('/integrations/types');
  integrationTypes.value = data;
});

async function handleSubmit() {
  saving.value = true;
  try {
    if (props.printer) {
      await printerStore.updatePrinter(props.printer.printerId, buildPayload());
    } else {
      await printerStore.createPrinter(buildPayload());
    }
    emit('saved');
  } finally {
    saving.value = false;
  }
}
</script>
