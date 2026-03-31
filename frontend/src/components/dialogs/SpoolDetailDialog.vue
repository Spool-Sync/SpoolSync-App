<template>
  <v-dialog
    :model-value="!!uiStore.spoolDetailId"
    :max-width="1100"
    :fullscreen="$vuetify.display.smAndDown"
    scrollable
    @update:model-value="(v) => { if (!v) uiStore.closeSpoolDetail() }"
  >
    <!-- Loading skeleton while spool not yet fetched -->
    <v-card v-if="uiStore.spoolDetailId && !spool" rounded="xl" min-height="200" class="d-flex align-center justify-center">
      <v-progress-circular indeterminate color="primary" />
    </v-card>

    <v-card v-else-if="spool" rounded="xl">
      <!-- Toolbar -->
      <v-toolbar density="compact" flat>
        <span
          :style="{ width: '14px', height: '14px', borderRadius: '50%', background: spool.filamentType?.colorHex || '#9E9E9E', border: '1px solid rgba(0,0,0,0.2)', flexShrink: 0, marginLeft: '16px', marginRight: '10px' }"
        />
        <v-toolbar-title class="text-body-1 font-weight-medium">
          {{ spool.filamentType?.brand }} {{ spool.filamentType?.name }}
        </v-toolbar-title>
        <v-chip size="x-small" variant="tonal" class="mr-3">{{ spool.filamentType?.material }}</v-chip>
        <v-btn
          color="primary"
          variant="tonal"
          size="small"
          prepend-icon="mdi-pencil"
          class="mr-2"
          @click="showEdit = true"
        >Edit</v-btn>
        <v-btn icon="mdi-close" variant="text" size="small" @click="uiStore.closeSpoolDetail()" />
      </v-toolbar>

      <v-divider />

      <v-card-text class="pa-6" style="max-height: 75vh; overflow-y: auto">
        <v-row>
          <v-col cols="12" md="4">
            <SpoolCard :spool="spool" />
          </v-col>
          <v-col cols="12" md="8">
            <v-card rounded="xl">
              <v-card-title class="pa-4 pb-2 d-flex align-center">
                Weight History
                <v-spacer />
                <v-btn-toggle
                  v-model="historyDays"
                  density="compact"
                  variant="outlined"
                  class="ml-2"
                >
                  <v-btn :value="7" size="small">7d</v-btn>
                  <v-btn :value="30" size="small">30d</v-btn>
                  <v-btn :value="90" size="small">90d</v-btn>
                </v-btn-toggle>
              </v-card-title>
              <v-card-text>
                <WeightHistoryChart
                  :history="history"
                  :spool-weight_g="spool.coreWeight_g ?? spool.filamentType?.spoolWeight_g ?? 200"
                />
              </v-card-text>
            </v-card>
          </v-col>
        </v-row>
      </v-card-text>
    </v-card>

    <!-- Nested edit dialog -->
    <v-dialog v-model="showEdit" max-width="500">
      <SpoolForm
        v-if="showEdit"
        :spool="spool"
        @saved="handleSaved"
        @cancel="showEdit = false"
      />
    </v-dialog>
  </v-dialog>
</template>

<script setup>
import { ref, watch } from 'vue';
import SpoolCard from '@/components/cards/SpoolCard.vue';
import SpoolForm from '@/components/forms/SpoolForm.vue';
import WeightHistoryChart from '@/components/charts/WeightHistoryChart.vue';
import { useUiStore } from '@/store/ui';
import { useSpoolStore } from '@/store/spools';
import apiClient from '@/services/apiClient';

const uiStore = useUiStore();
const spoolStore = useSpoolStore();

const spool = ref(null);
const history = ref([]);
const historyDays = ref(30);
const showEdit = ref(false);

watch(
  () => uiStore.spoolDetailId,
  async (spoolId) => {
    if (!spoolId) {
      spool.value = null;
      history.value = [];
      historyDays.value = 30;
      showEdit.value = false;
      return;
    }
    spool.value = null;
    spool.value = await spoolStore.fetchSpool(spoolId).catch(() => null);
    if (!spool.value) { uiStore.closeSpoolDetail(); return; }
    await loadHistory(spoolId);
  },
);

watch(historyDays, () => {
  if (uiStore.spoolDetailId) loadHistory(uiStore.spoolDetailId);
});

async function loadHistory(spoolId) {
  const { data } = await apiClient.get(`/spools/${spoolId}/history`, {
    params: { days: historyDays.value },
  });
  history.value = data;
}

async function handleSaved() {
  showEdit.value = false;
  const id = uiStore.spoolDetailId;
  spool.value = await spoolStore.fetchSpool(id).catch(() => null);
  await loadHistory(id);
}
</script>
