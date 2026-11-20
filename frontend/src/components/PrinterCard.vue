<template>
  <v-card
    rounded="xl"
    class="printer-card"
    :class="`printer-card--${printer.status.toLowerCase()}`"
  >
    <!-- Image / camera placeholder -->
    <div
      class="printer-image-area"
      @click="$router.push(`/printers/${printer.printerId}`)"
    >
      <!-- Camera stream -->
      <div v-if="printer.cameraUrl && cameraToken" class="camera-stream">
        <!-- Instant poster: last cached frame, shown until the live stream warms up -->
        <img
          v-show="!posterError"
          class="camera-poster"
          :src="`/api/v1/printers/${printer.printerId}/camera/poster?token=${cameraToken}&a=${posterAttempt}`"
          alt="Latest camera frame"
          @error="onPosterError"
        />
        <!-- Live MJPEG stream, fades in over the poster once the first frame arrives -->
        <img
          class="camera-live"
          :class="{ 'camera-live--ready': streamLive }"
          :src="`/api/v1/printers/${printer.printerId}/camera?token=${cameraToken}`"
          alt="Camera stream"
          @load="streamLive = true"
          @error="cameraError = true"
        />
        <div v-if="cameraError && !streamLive" class="camera-error">
          <v-icon size="32" color="error" class="mb-1">mdi-camera-off</v-icon>
          <div class="text-caption text-medium-emphasis">
            Stream unavailable
          </div>
        </div>
      </div>

      <!-- No camera: show job thumbnail if available -->
      <div v-else-if="jobThumbnailUrl" class="camera-stream">
        <img
          :src="jobThumbnailUrl"
          alt="Job preview"
          @error="thumbnailError = true"
        />
        <div v-if="thumbnailError" class="camera-placeholder">
          <v-icon size="56" class="placeholder-icon">mdi-printer-3d</v-icon>
        </div>
      </div>

      <!-- Fallback placeholder -->
      <div v-else class="camera-placeholder">
        <v-icon size="56" class="placeholder-icon">mdi-printer-3d</v-icon>
        <div
          v-if="printer.cameraUrl"
          class="placeholder-label text-caption text-medium-emphasis mt-2"
        >
          <v-progress-circular size="16" width="2" indeterminate class="mr-1" />
          Connecting…
        </div>
        <div
          v-else
          class="placeholder-label text-caption text-medium-emphasis mt-2"
        >
          No camera configured
        </div>
      </div>

      <!-- Status badge overlaid on image -->
      <div class="status-overlay">
        <PrinterStatusChip
          :status="printer.status"
          :printer-type="printer.type"
          size="x-small"
        />
      </div>

      <!-- Printing progress overlay -->
      <div
        v-if="printer.status === 'PRINTING' && printer.printProgress != null"
        class="progress-overlay"
      >
        <v-progress-linear
          :model-value="printer.printProgress"
          color="primary"
          height="3"
          rounded
        />
      </div>
    </div>

    <!-- Card body -->
    <v-card-text class="pt-3 pb-2 px-3">
      <div class="d-flex align-center justify-space-between mb-1">
        <div
          class="text-subtitle-2 font-weight-bold text-truncate flex-grow-1 mr-2"
          style="cursor: pointer"
          @click="$router.push(`/printers/${printer.printerId}`)"
        >
          {{ printer.name }}
        </div>
        <v-tooltip
          v-if="printer.prusaProxy?.enabled"
          location="bottom"
          :text="prusaProxyTip"
        >
          <template #activator="{ props: tip }">
            <v-icon
              v-bind="tip"
              :icon="prusaProxyIcon"
              :color="prusaProxyColor"
              size="small"
              class="mr-1"
            />
          </template>
        </v-tooltip>
        <div class="d-flex ga-1">
          <!-- Firmware update available → jump to the updater on the detail page -->
          <v-tooltip
            v-if="firmwareUpdate?.updateAvailable"
            location="bottom"
            :text="`Firmware ${firmwareUpdate.latestVersion} available (installed ${firmwareUpdate.currentVersion})`"
          >
            <template #activator="{ props: tip }">
              <v-btn
                v-bind="tip"
                icon="mdi-cloud-download-outline"
                size="x-small"
                variant="text"
                density="compact"
                color="info"
                class="firmware-update-btn"
                @click.stop="$router.push(`/printers/${printer.printerId}?firmware=1`)"
              />
            </template>
          </v-tooltip>
          <v-btn
            icon="mdi-sync"
            size="x-small"
            variant="text"
            density="compact"
            @click.stop="$emit('sync', printer.printerId)"
          />
          <v-btn
            icon="mdi-pencil"
            size="x-small"
            variant="text"
            density="compact"
            @click.stop="$emit('edit', printer)"
          />
        </div>
      </div>

      <!-- Filament slots -->
      <div v-if="sortedHolders.length" class="filament-slots">
        <div
          v-for="holder in sortedHolders"
          :key="holder.spoolHolderId"
          class="filament-slot"
          :class="{
            'filament-slot--active': isActiveTool(holder),
            'filament-slot--empty': !holder.associatedSpool && !holder.stagedSpool,
            'filament-slot--staged': holder.stagedSpool,
          }"
        >
          <!-- Active nozzle indicator -->
          <v-icon
            v-if="isActiveTool(holder)"
            size="12"
            class="slot-active-icon text-primary"
          >
            mdi-printer-3d-nozzle-outline
          </v-icon>

          <!-- Color swatch — split when staged -->
          <div
            class="slot-color"
            :class="{
              'slot-color--empty': !holder.associatedSpool?.filamentType?.colorHex && !holder.stagedSpool?.filamentType?.colorHex,
              'slot-color--split': holder.stagedSpool,
            }"
            :style="holder.stagedSpool ? {
              background: `linear-gradient(to bottom,
                ${holder.stagedSpool.filamentType?.colorHex || 'rgba(var(--v-border-color),0.25)'} 50%,
                ${holder.associatedSpool?.filamentType?.colorHex || 'rgba(var(--v-border-color),0.25)'} 50%)`
            } : {
              background: holder.associatedSpool?.filamentType?.colorHex || 'transparent',
            }"
          />

          <div class="slot-info">
            <div
              class="slot-name text-caption font-weight-medium text-truncate"
            >
              {{ holder.name }}
            </div>

            <!-- Staged + current split view -->
            <template v-if="holder.stagedSpool">
              <!-- Staged (top / incoming) -->
              <div class="slot-staged-row">
                <div class="slot-material text-caption text-truncate" style="font-weight: 500;">
                  {{ holder.stagedSpool.filamentType?.material || "—" }}
                </div>
                <div class="slot-filament text-caption text-truncate" style="opacity: 0.85;">
                  {{ holder.stagedSpool.filamentType?.brand }}
                  {{ holder.stagedSpool.filamentType?.name }}
                </div>
              </div>

              <!-- Divider -->
              <div class="slot-split-divider" />

              <!-- Current (bottom / outgoing) -->
              <div class="slot-current-row">
                <template v-if="holder.associatedSpool">
                  <div class="slot-material text-caption text-medium-emphasis text-truncate">
                    {{ holder.associatedSpool.filamentType?.material || "—" }}
                  </div>
                  <div class="slot-filament text-caption text-truncate" style="opacity: 0.5;">
                    {{ holder.associatedSpool.filamentType?.brand }}
                    {{ holder.associatedSpool.filamentType?.name }}
                  </div>
                  <div class="slot-weight text-caption text-medium-emphasis" style="opacity: 0.5;">
                    {{ remainingGrams(holder) }}g left
                  </div>
                </template>
                <div v-else class="slot-material text-caption text-medium-emphasis" style="opacity: 0.5;">
                  Empty
                </div>
              </div>
            </template>

            <!-- Normal (no staged) -->
            <template v-else-if="holder.associatedSpool">
              <div
                class="slot-material text-caption text-medium-emphasis text-truncate"
              >
                {{ holder.associatedSpool.filamentType?.material || "—" }}
              </div>
              <div
                class="slot-filament text-caption text-truncate"
                style="opacity: 0.75"
              >
                {{ holder.associatedSpool.filamentType?.brand }}
                {{ holder.associatedSpool.filamentType?.name }}
              </div>
              <div class="slot-weight text-caption text-medium-emphasis">
                {{ remainingGrams(holder) }}g left
              </div>
            </template>
            <div v-else class="slot-material text-caption text-medium-emphasis">
              Empty
            </div>
          </div>
        </div>
      </div>

      <div v-else class="text-caption text-medium-emphasis py-2">
        No holders configured —
        <router-link :to="`/printers/${printer.printerId}`" class="text-primary"
          >Configure</router-link
        >
      </div>
    </v-card-text>
  </v-card>
</template>

<script setup>
import { ref, computed } from "vue";
import { useRouter } from "vue-router";
import PrinterStatusChip from "@/components/PrinterStatusChip.vue";
import { useAuthStore } from "@/store/auth";
import { usePrinterStore } from "@/store/printers";

const props = defineProps({
  printer: { type: Object, required: true },
});

defineEmits(["edit", "sync"]);

useRouter();

const authStore = useAuthStore();
const printerStore = usePrinterStore();

// Firmware update availability, filled by PrintersView's fetchFirmwareUpdates().
// Undefined until that resolves, which simply means no badge.
const firmwareUpdate = computed(() => printerStore.firmwareUpdates[props.printer.printerId] ?? null);

const cameraToken = computed(() => authStore.token);
const cameraError = ref(false);
const streamLive = ref(false); // true once the live MJPEG stream has rendered a frame
const posterError = ref(false); // true once we've given up fetching a poster
const posterAttempt = ref(0); // cache-buster; bumped to retry a cold poster
const POSTER_MAX_ATTEMPTS = 5;

// A cold poster returns 404 instantly while the backend captures one in the
// background; retry a few times so it appears without a full page reload.
function onPosterError() {
  if (posterAttempt.value >= POSTER_MAX_ATTEMPTS) {
    posterError.value = true;
    return;
  }
  setTimeout(() => { posterAttempt.value += 1; }, 3000);
}
const thumbnailError = ref(false);

// Prusa Connect proxy health (single-connection mode): the backend relays Prusa
// Connect for this printer. Surfaced as a small cloud badge on the card.
const prusaProxyState = computed(() => props.printer.prusaProxy?.state || "down");
const prusaProxyIcon = computed(() => ({
  connected: "mdi-cloud-check",
  connecting: "mdi-cloud-sync",
  error: "mdi-cloud-alert",
  down: "mdi-cloud-off-outline",
}[prusaProxyState.value] || "mdi-cloud-off-outline"));
const prusaProxyColor = computed(() => ({
  connected: "success",
  connecting: "warning",
  error: "error",
  down: "grey",
}[prusaProxyState.value] || "grey"));
const prusaProxyTip = computed(() => {
  const s = props.printer.prusaProxy;
  if (!s) return "";
  const base = `Prusa Connect proxy: ${s.state}`;
  return s.lastError ? `${base} — ${s.lastError}` : base;
});

const jobThumbnailUrl = computed(() => {
  if (props.printer.cameraUrl) return null; // camera takes priority
  const path = props.printer.currentJobDetails?.storagePath;
  if (!path || !cameraToken.value) return null;
  return `/api/v1/printers/${props.printer.printerId}/files/thumbnail?path=${encodeURIComponent(path)}&token=${cameraToken.value}`;
});

const sortedHolders = computed(() =>
  [...(props.printer.spoolHolders ?? [])].sort((a, b) =>
    a.createdAt < b.createdAt ? -1 : 1,
  ),
);

function isActiveTool(holder) {
  return (
    props.printer.status === "PRINTING" &&
    props.printer.activeTool === holder.slotIndex
  );
}

function remainingGrams(holder) {
  const spool = holder.associatedSpool;
  if (!spool) return 0;
  const tare = spool.filamentType?.spoolWeight_g ?? 200;
  const current = holder.currentWeight_g ?? spool.currentWeight_g ?? 0;
  return Math.round(Math.max(0, current - tare));
}
</script>

<style scoped>
.printer-card {
  display: flex;
  flex-direction: column;
  transition: box-shadow 0.2s;
}

.printer-card:hover {
  box-shadow: 0 4px 20px rgba(0, 0, 0, 0.12) !important;
}

/* Update badge — a slow pulse so it reads as "new" without nagging. */
.firmware-update-btn {
  animation: firmware-pulse 2.4s ease-in-out infinite;
}

@keyframes firmware-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.45; }
}

@media (prefers-reduced-motion: reduce) {
  .firmware-update-btn { animation: none; }
}

/* ── Image area ─────────────────────────────────────────── */
.printer-image-area {
  position: relative;
  aspect-ratio: 16 / 9;
  background: rgba(var(--v-theme-surface-variant), 0.5);
  border-radius: 12px 12px 0 0;
  overflow: hidden;
  cursor: pointer;
  flex-shrink: 0;
}

.camera-stream {
  width: 100%;
  height: 100%;
  position: relative;
}

.camera-stream img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

/* Poster and live stream are stacked; the live stream fades in over the poster. */
.camera-stream .camera-poster,
.camera-stream .camera-live {
  position: absolute;
  inset: 0;
}
.camera-stream .camera-live {
  opacity: 0;
  transition: opacity 0.4s ease;
}
.camera-stream .camera-live--ready {
  opacity: 1;
}

.camera-error {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  background: rgba(var(--v-theme-surface-variant), 0.85);
}

.camera-placeholder {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
}

.placeholder-icon {
  opacity: 0.25;
}

.placeholder-label {
  opacity: 0.5;
}

.status-overlay {
  position: absolute;
  top: 8px;
  right: 8px;
}

.progress-overlay {
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
}

/* ── Printing state tint ───────────────────────────────── */
.printer-card--printing .printer-image-area {
  background: rgba(var(--v-theme-primary), 0.08);
}

.printer-card--error .printer-image-area {
  background: rgba(var(--v-theme-error), 0.08);
}

/* ── Filament slots ─────────────────────────────────────── */
.filament-slots {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.filament-slot {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 7px 9px;
  border-radius: 8px;
  border: 1.5px solid rgba(var(--v-border-color), 0.2);
  background: rgba(var(--v-theme-surface-variant), 0.3);
  transition:
    border-color 0.15s,
    background 0.15s;
  position: relative;
  min-width: 0;
}

.filament-slot--active {
  border-color: rgba(var(--v-theme-primary), 0.55);
  background: rgba(var(--v-theme-primary), 0.06);
}

.filament-slot--empty {
  opacity: 0.55;
  border-style: dashed;
}

.filament-slot--staged {
  border-color: rgba(var(--v-theme-warning), 0.5);
  background: rgba(var(--v-theme-warning), 0.04);
}

.slot-active-icon {
  position: absolute;
  top: 6px;
  right: 7px;
}

.slot-color {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  flex-shrink: 0;
  margin-top: 3px;
  border: 1.5px solid rgba(0, 0, 0, 0.15);
}

.slot-color--empty {
  border: 1.5px dashed rgba(var(--v-border-color), 0.4);
  background: transparent !important;
}

.slot-color--split {
  border-radius: 4px;
  height: 100%;
  width: 14px;
  align-self: stretch;
  margin-top: 0;
  border: 1.5px solid rgba(0, 0, 0, 0.12);
}

.slot-info {
  min-width: 0;
  flex: 1;
}

.slot-name {
  line-height: 1.3;
}

.slot-material {
  line-height: 1.2;
}

.slot-filament {
  line-height: 1.2;
}

.slot-weight {
  line-height: 1.2;
}

.slot-staged-row {
  line-height: 1.2;
}

.slot-split-divider {
  height: 1px;
  background: rgba(var(--v-border-color), 0.25);
  margin: 4px 0;
}

.slot-current-row {
  line-height: 1.2;
}
</style>
