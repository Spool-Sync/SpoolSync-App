<template>
  <div>
    <div class="d-flex align-center mb-4">
      <h1 class="text-h5 font-weight-bold">Storage</h1>
      <v-spacer />
      <v-btn
        v-if="tab === 'locations'"
        color="primary"
        prepend-icon="mdi-plus"
        @click="showForm = true"
      >
        Add Location
      </v-btn>
    </div>

    <v-tabs v-model="tab" class="mb-4">
      <v-tab value="inventory" prepend-icon="mdi-view-column-outline">Inventory</v-tab>
      <v-tab value="locations" prepend-icon="mdi-map-marker-outline">Locations</v-tab>
    </v-tabs>

    <v-window v-model="tab">
      <v-window-item value="inventory">
        <StorageKanban />
      </v-window-item>

      <v-window-item value="locations">
        <v-text-field
          v-model="locationSearch"
          label="Search locations"
          prepend-inner-icon="mdi-magnify"
          variant="outlined"
          density="compact"
          clearable
          class="mb-4"
          style="max-width: 400px"
        />
        <StorageLocationTable
          :locations="locationStore.locations"
          :loading="locationStore.loading"
          :search="locationSearch"
          @edit="openEdit"
          @delete="openDeleteConfirm"
        />
      </v-window-item>
    </v-window>

    <v-dialog v-model="showForm" max-width="500">
      <StorageLocationForm :location="editingLocation" @saved="handleSaved" @cancel="closeForm" />
    </v-dialog>

    <!-- Delete confirmation -->
    <v-dialog v-model="showDeleteConfirm" max-width="420">
      <v-card rounded="xl">
        <v-card-title class="pa-4">Delete Location</v-card-title>
        <v-card-text>
          <template v-if="deletingSpoolCount > 0">
            <strong>{{ deletingLocation?.name }}</strong> has
            {{ deletingSpoolCount }} spool{{ deletingSpoolCount === 1 ? '' : 's' }}.
            Deleting it will remove {{ deletingSpoolCount === 1 ? 'it' : 'them' }} from this
            location — the spool{{ deletingSpoolCount === 1 ? '' : 's' }} {{ deletingSpoolCount === 1 ? 'is' : 'are' }} kept.
            Are you sure?
          </template>
          <template v-else>
            Are you sure you want to delete <strong>{{ deletingLocation?.name }}</strong>?
            This cannot be undone.
          </template>
        </v-card-text>
        <v-card-actions class="pa-4 pt-0">
          <v-spacer />
          <v-btn @click="showDeleteConfirm = false">Cancel</v-btn>
          <v-btn color="error" :loading="deleting" @click="confirmDelete">Delete</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue';
import StorageLocationTable from '@/components/tables/StorageLocationTable.vue';
import StorageLocationForm from '@/components/forms/StorageLocationForm.vue';
import StorageKanban from '@/components/StorageKanban.vue';
import { useStorageLocationStore } from '@/store/storageLocations';

const locationStore = useStorageLocationStore();

const tab = ref('inventory');
const showForm = ref(false);
const editingLocation = ref(null);
const locationSearch = ref('');

const showDeleteConfirm = ref(false);
const deletingLocation = ref(null);
const deleting = ref(false);
const deletingSpoolCount = computed(() => deletingLocation.value?.spools?.length || 0);

onMounted(() => locationStore.fetchLocations());

function openEdit(location) {
  editingLocation.value = location;
  showForm.value = true;
}

function closeForm() {
  showForm.value = false;
  editingLocation.value = null;
}

function handleSaved(location) {
  if (editingLocation.value) {
    locationStore.handleLocationUpdated(location);
  } else {
    locationStore.handleLocationCreated(location);
  }
  closeForm();
}

function openDeleteConfirm(location) {
  deletingLocation.value = location;
  showDeleteConfirm.value = true;
}

async function confirmDelete() {
  if (!deletingLocation.value) return;
  deleting.value = true;
  try {
    await locationStore.deleteLocation(deletingLocation.value.storageLocationId);
    showDeleteConfirm.value = false;
    deletingLocation.value = null;
  } finally {
    deleting.value = false;
  }
}
</script>
