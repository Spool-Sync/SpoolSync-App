<style>
html,
body,
#app {
  height: 100vh;
  overflow: hidden;
}

/* ── Upload toast ─────────────────────────────────────────────────────── */
.upload-toast {
  position: fixed;
  bottom: 24px;
  right: 24px;
  width: 340px;
  z-index: 9999;
  border-radius: 20px;
  overflow: hidden;
  box-shadow: 0 8px 32px rgba(0,0,0,0.22), 0 2px 8px rgba(0,0,0,0.12);
  background: rgb(var(--v-theme-surface));
  border: 1px solid rgba(var(--v-border-color), 0.12);
}

.upload-toast__body {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 16px 16px 14px;
}

.upload-toast__icon-wrap {
  flex-shrink: 0;
  width: 48px;
  height: 48px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  position: relative;
}

.upload-toast__icon-wrap--uploading { background: rgba(var(--v-theme-primary), 0.1); }
.upload-toast__icon-wrap--done      { background: rgba(var(--v-theme-success), 0.12); }
.upload-toast__icon-wrap--error     { background: rgba(var(--v-theme-error),   0.1); }

.upload-toast__ring {
  position: absolute;
  inset: 0;
  transform: rotate(-90deg);
}
.upload-toast__ring-track {
  fill: none;
  stroke: rgba(var(--v-theme-primary), 0.15);
  stroke-width: 3;
}
.upload-toast__ring-fill {
  fill: none;
  stroke: rgb(var(--v-theme-primary));
  stroke-width: 3;
  stroke-linecap: round;
  transition: stroke-dashoffset 0.4s ease;
}
.upload-toast__pct {
  font-size: 11px;
  font-weight: 700;
  color: rgb(var(--v-theme-primary));
  letter-spacing: -0.3px;
  position: relative;
  z-index: 1;
}

.upload-toast__text {
  flex: 1;
  min-width: 0;
}
.upload-toast__filename {
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: rgb(var(--v-theme-on-surface));
  line-height: 1.3;
}
.upload-toast__printer {
  font-size: 11px;
  color: rgba(var(--v-theme-on-surface), 0.5);
  margin-top: 1px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.upload-toast__message {
  font-size: 11px;
  margin-top: 4px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.upload-toast__message--uploading { color: rgba(var(--v-theme-on-surface), 0.45); }
.upload-toast__message--done      { color: rgb(var(--v-theme-success)); }
.upload-toast__message--error     { color: rgb(var(--v-theme-error)); }

.upload-toast__bar {
  height: 3px;
  background: rgba(var(--v-theme-primary), 0.12);
}
.upload-toast__bar-fill {
  height: 100%;
  background: linear-gradient(90deg, rgb(var(--v-theme-primary)), rgba(var(--v-theme-primary), 0.6));
  border-radius: 0 2px 2px 0;
  transition: width 0.4s ease;
}

/* transitions */
.upload-enter-active { transition: transform 0.3s cubic-bezier(0.34,1.56,0.64,1), opacity 0.25s ease; }
.upload-leave-active { transition: transform 0.25s ease, opacity 0.25s ease; }
.upload-enter-from  { transform: translateY(16px) scale(0.96); opacity: 0; }
.upload-leave-to    { transform: translateY(8px) scale(0.97); opacity: 0; }
</style>

<template>
  <v-app :theme="uiStore.theme">
    <AppLayout v-if="authStore.isAuthenticated" />
    <RouterView v-else />
    <LedController v-if="authStore.isAuthenticated" v-model="ledControllerOpen" />

    <!-- Global print-upload progress toast -->
    <Teleport to="body">
      <Transition name="upload">
        <div v-if="authStore.isAuthenticated && uiStore.printUpload" class="upload-toast">
          <div class="upload-toast__body">
            <!-- Icon / ring -->
            <div class="upload-toast__icon-wrap" :class="`upload-toast__icon-wrap--${uiStore.printUpload.status}`">
              <template v-if="uiStore.printUpload.status === 'uploading'">
                <svg class="upload-toast__ring" viewBox="0 0 48 48">
                  <circle class="upload-toast__ring-track" cx="24" cy="24" r="20" />
                  <circle
                    class="upload-toast__ring-fill"
                    cx="24" cy="24" r="20"
                    :stroke-dasharray="`${2 * Math.PI * 20}`"
                    :stroke-dashoffset="`${2 * Math.PI * 20 * (1 - uiStore.printUpload.progress / 100)}`"
                  />
                </svg>
                <span class="upload-toast__pct">{{ uiStore.printUpload.progress }}%</span>
              </template>
              <v-icon v-else-if="uiStore.printUpload.status === 'done'" color="success" size="22">mdi-check-circle</v-icon>
              <v-icon v-else color="error" size="22">mdi-alert-circle</v-icon>
            </div>

            <!-- Text -->
            <div class="upload-toast__text">
              <div class="upload-toast__filename">{{ uiStore.printUpload.fileName }}</div>
              <div class="upload-toast__printer">{{ uiStore.printUpload.printerName }}</div>
              <div class="upload-toast__message" :class="`upload-toast__message--${uiStore.printUpload.status}`">
                {{ uiStore.printUpload.message }}
              </div>
            </div>
          </div>

          <!-- Bottom progress bar (uploading only) -->
          <div v-if="uiStore.printUpload.status === 'uploading'" class="upload-toast__bar">
            <div class="upload-toast__bar-fill" :style="{ width: uiStore.printUpload.progress + '%' }" />
          </div>
        </div>
      </Transition>
    </Teleport>
  </v-app>
</template>

<script setup>
import { ref, onMounted, onUnmounted } from "vue";
import AppLayout from "@/components/Layout/AppLayout.vue";
import LedController from "@/components/LedController.vue";
import { useAuthStore } from "@/store/auth";
import { useUiStore } from "@/store/ui";
import { websocketService } from "@/services/websocketService";

const authStore = useAuthStore();
const uiStore = useUiStore();
const ledControllerOpen = ref(false);

// Konami code: ↑ ↑ ↓ ↓ ← → ← → B A
const KONAMI = [
  'ArrowUp','ArrowUp','ArrowDown','ArrowDown',
  'ArrowLeft','ArrowRight','ArrowLeft','ArrowRight',
  'KeyB','KeyA',
];
const konamiProgress = ref(0);

function onKeyDown(e) {
  if (e.code === KONAMI[konamiProgress.value]) {
    konamiProgress.value++;
    if (konamiProgress.value === KONAMI.length) {
      konamiProgress.value = 0;
      if (authStore.isAuthenticated) ledControllerOpen.value = true;
    }
  } else {
    konamiProgress.value = e.code === KONAMI[0] ? 1 : 0;
  }
}

onMounted(async () => {
  await authStore.restoreSession();
  if (authStore.isAuthenticated) {
    websocketService.connect();
  }
  window.addEventListener('keydown', onKeyDown);
});

onUnmounted(() => {
  window.removeEventListener('keydown', onKeyDown);
});
</script>
