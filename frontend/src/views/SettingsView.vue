<template>
  <div>
    <h1 class="text-h5 font-weight-bold mb-4">Settings</h1>

    <v-row>
      <v-col cols="12" md="6">
        <!-- Profile -->
        <v-card rounded="xl" class="mb-4">
          <v-card-title class="pa-4 pb-2 d-flex align-center gap-2">
            <v-icon color="primary">mdi-account-circle</v-icon>
            Profile
          </v-card-title>
          <v-card-text>
            <v-text-field
              v-model="username"
              label="Username"
              variant="outlined"
              density="compact"
              class="mb-2"
            />
            <v-text-field
              v-model="email"
              label="Email"
              type="email"
              variant="outlined"
              density="compact"
            />
          </v-card-text>
          <v-card-actions class="pa-4 pt-0">
            <v-spacer />
            <v-btn color="primary" @click="saveProfile">Save</v-btn>
          </v-card-actions>
        </v-card>

        <!-- Appearance -->
        <v-card rounded="xl" class="mb-4">
          <v-card-title class="pa-4 pb-2 d-flex align-center gap-2">
            <v-icon color="primary">mdi-palette</v-icon>
            Appearance
          </v-card-title>
          <v-card-text>
            <v-switch
              :model-value="uiStore.theme === 'dark'"
              label="Dark Mode"
              color="primary"
              inset
              @update:model-value="uiStore.toggleTheme()"
            />
          </v-card-text>
        </v-card>

        <!-- Display Preferences -->
        <v-card rounded="xl" class="mb-4">
          <v-card-title class="pa-4 pb-2 d-flex align-center gap-2">
            <v-icon color="primary">mdi-table-cog</v-icon>
            Display Preferences
          </v-card-title>
          <v-card-text>
            <v-select
              v-model="tableGroupBy"
              :items="groupByOptions"
              item-title="label"
              item-value="value"
              label="Default table grouping"
              prepend-inner-icon="mdi-group"
              variant="outlined"
              density="compact"
              hint="How spools are grouped in the filament table"
              persistent-hint
              @update:model-value="saveDisplayPrefs"
            />
          </v-card-text>
        </v-card>

        <!-- Change Password -->
        <v-card rounded="xl" class="mb-4">
          <v-card-title class="pa-4 pb-2 d-flex align-center gap-2">
            <v-icon color="primary">mdi-lock-reset</v-icon>
            Change Password
          </v-card-title>
          <v-card-text>
            <v-text-field
              v-if="authStore.user?.hasPassword !== false"
              v-model="currentPassword"
              label="Current Password"
              :type="showPw ? 'text' : 'password'"
              variant="outlined"
              density="compact"
              autocomplete="current-password"
              class="mb-2"
            />
            <v-text-field
              v-model="newPassword"
              label="New Password"
              :type="showPw ? 'text' : 'password'"
              variant="outlined"
              density="compact"
              :append-inner-icon="showPw ? 'mdi-eye-off' : 'mdi-eye'"
              class="mb-2"
              @click:append-inner="showPw = !showPw"
            />
            <v-text-field
              v-if="newPassword"
              v-model="confirmPassword"
              label="Confirm New Password"
              :type="showPw ? 'text' : 'password'"
              variant="outlined"
              density="compact"
              :error-messages="confirmPassword && confirmPassword !== newPassword ? ['Passwords do not match'] : []"
            />
          </v-card-text>
          <v-card-actions class="pa-4 pt-0">
            <v-spacer />
            <v-btn
              color="primary"
              :disabled="!newPassword || newPassword !== confirmPassword || (authStore.user?.hasPassword !== false && !currentPassword)"
              :loading="changingPw"
              @click="changePassword"
            >
              Update Password
            </v-btn>
          </v-card-actions>
        </v-card>

        <!-- API Tokens -->
        <v-card rounded="xl" class="mb-4">
          <v-card-title class="pa-4 pb-1 d-flex align-center gap-2">
            <v-icon color="primary">mdi-key-chain</v-icon>
            API Tokens
          </v-card-title>
          <v-card-subtitle class="px-4 pb-2 text-medium-emphasis">
            Long-lived tokens for external integrations. Each token is shown once on creation.
          </v-card-subtitle>
          <v-card-text class="pa-0">
            <v-table v-if="apiTokens.length" density="compact">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Prefix</th>
                  <th>Permissions</th>
                  <th>Last Used</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="t in apiTokens" :key="t.tokenId">
                  <td class="text-body-2">{{ t.name }}</td>
                  <td><code class="text-caption">{{ t.prefix }}…</code></td>
                  <td class="text-caption text-medium-emphasis">
                    {{ t.permissions?.length ? t.permissions.join(', ') : 'none' }}
                  </td>
                  <td class="text-body-2 text-medium-emphasis">{{ t.lastUsedAt ? new Date(t.lastUsedAt).toLocaleDateString() : 'Never' }}</td>
                  <td class="text-right">
                    <v-btn
                      size="x-small"
                      variant="text"
                      color="error"
                      icon="mdi-delete-outline"
                      @click="revokeToken(t.tokenId)"
                    />
                  </td>
                </tr>
              </tbody>
            </v-table>
            <div v-else class="px-4 py-3 text-body-2 text-medium-emphasis">
              No API tokens yet.
            </div>
          </v-card-text>
          <v-card-actions class="pa-4 pt-2">
            <v-spacer />
            <v-btn color="primary" prepend-icon="mdi-plus" @click="showCreateTokenDialog = true">Create Token</v-btn>
          </v-card-actions>
        </v-card>
      </v-col>

      <v-col cols="12" md="6">
        <!-- Integrations -->
        <v-card rounded="xl" class="mb-4">
          <v-card-title class="pa-4 pb-2 d-flex align-center gap-2">
            <v-icon color="primary">mdi-printer-3d</v-icon>
            Printer Integrations
          </v-card-title>
          <v-card-text>
            <v-list density="compact">
              <v-list-item
                v-for="integration in integrations"
                :key="integration.id"
                :title="integration.name"
                :subtitle="`v${integration.version} — ${integration.description}`"
                prepend-icon="mdi-printer-3d"
              >
                <template #append>
                  <v-chip size="small" color="success" variant="tonal">Active</v-chip>
                </template>
              </v-list-item>
            </v-list>
            <v-file-input
              v-if="authStore.isAdmin"
              label="Upload Integration Config (JSON)"
              accept=".json"
              prepend-icon="mdi-upload"
              variant="outlined"
              density="compact"
              class="mt-4"
              @change="uploadIntegration"
            />
          </v-card-text>
        </v-card>

        <!-- Scan & Scale -->
        <v-card rounded="xl" class="mb-4">
          <v-card-title class="pa-4 pb-2 d-flex align-center gap-2">
            <v-icon color="primary">mdi-scale</v-icon>
            Scan &amp; Scale
          </v-card-title>
          <v-card-text>
            <p class="text-body-2 text-medium-emphasis mb-3">
              When a known spool is placed on your default scale (identified by NFC),
              the spool edit dialog opens automatically. You can also scan NFC tags with
              the button in the top navigation bar.
            </p>
            <v-select
              v-model="defaultScaleId"
              :items="scaleHolders"
              item-title="label"
              item-value="spoolHolderId"
              label="Default scale (ESP32 channel)"
              prepend-inner-icon="mdi-chip"
              variant="outlined"
              density="compact"
              clearable
              hint="Select the spool holder / channel that acts as your main weigh station"
              persistent-hint
              class="mb-3"
              @update:model-value="saveScalePrefs"
            />
            <v-switch
              v-model="autoOpenOnScale"
              label="Auto-open spool edit on scale detection"
              color="primary"
              inset
              density="compact"
              @update:model-value="saveScalePrefs"
            />
          </v-card-text>
        </v-card>

        <!-- Self-service registration (settings:edit) -->
        <v-card v-if="canEditSettings" rounded="xl" class="mb-4">
          <v-card-title class="pa-4 pb-2 d-flex align-center gap-2">
            <v-icon color="primary">mdi-account-plus</v-icon>
            Registration
          </v-card-title>
          <v-card-text>
            <v-switch
              v-model="registrationEnabled"
              label="Allow anyone to create an account"
              color="primary"
              inset
              density="compact"
              hide-details
              :loading="savingRegistration"
              :disabled="savingRegistration"
              @update:model-value="saveRegistration"
            />
            <div class="text-caption text-medium-emphasis mt-2">
              When off, the sign-in page shows no "Create account" option and only an administrator can add users.
            </div>
          </v-card-text>
        </v-card>

        <!-- OIDC SSO Config (admin only) -->
        <v-card v-if="authStore.isAdmin" rounded="xl" class="mb-4">
          <v-card-title class="pa-4 pb-2 d-flex align-center gap-2">
            <v-icon color="primary">mdi-shield-account</v-icon>
            Single Sign-On (OIDC)
          </v-card-title>
          <v-card-text>
            <v-switch
              v-model="oidcForm.enabled"
              label="Enable SSO"
              color="primary"
              inset
              density="compact"
              class="mb-2"
            />
            <v-text-field
              v-model="oidcForm.issuer"
              label="Issuer URL"
              placeholder="https://auth.example.com/application/o/spoolsync/"
              variant="outlined"
              density="compact"
              :required="oidcForm.enabled"
              hint="Your identity provider's issuer URL"
              persistent-hint
              class="mb-2"
            />
            <v-text-field
              v-model="oidcForm.clientId"
              label="Client ID"
              variant="outlined"
              density="compact"
              :required="oidcForm.enabled"
              class="mb-2"
            />
            <v-text-field
              v-model="oidcForm.clientSecret"
              label="Client Secret"
              :type="showOidcSecret ? 'text' : 'password'"
              :append-inner-icon="showOidcSecret ? 'mdi-eye-off' : 'mdi-eye'"
              variant="outlined"
              density="compact"
              :placeholder="oidcSecretPlaceholder"
              class="mb-2"
              @click:append-inner="showOidcSecret = !showOidcSecret"
            />
            <v-card variant="tonal" color="surface-variant" rounded="lg" class="mb-3">
              <v-card-text class="pa-3">
                <div class="text-caption text-medium-emphasis mb-1">Redirect URI — register this in your identity provider</div>
                <div class="d-flex align-center gap-2">
                  <code class="text-body-2 flex-grow-1" style="word-break: break-all">{{ oidcCallbackUrl }}</code>
                  <v-btn
                    :icon="callbackCopied ? 'mdi-check' : 'mdi-content-copy'"
                    :color="callbackCopied ? 'success' : undefined"
                    size="x-small"
                    variant="text"
                    @click="copyCallbackUrl"
                  />
                </div>
              </v-card-text>
            </v-card>
            <v-alert v-if="oidcSaveSuccess" type="success" variant="tonal" density="compact" class="mt-2">
              SSO configuration saved.
            </v-alert>
          </v-card-text>
          <v-card-actions class="pa-4 pt-0">
            <v-spacer />
            <v-btn color="primary" :loading="savingOidc" @click="saveOidcConfig">Save</v-btn>
          </v-card-actions>
        </v-card>
        <!-- About / Version -->
        <v-card rounded="xl" class="mb-4">
          <v-card-title class="pa-4 pb-2 d-flex align-center gap-2">
            <v-icon color="primary">mdi-information-outline</v-icon>
            About
          </v-card-title>
          <v-card-text>
            <v-list density="compact">
              <v-list-item>
                <template #prepend>
                  <v-icon class="mr-3">mdi-application</v-icon>
                </template>
                <v-list-item-title class="text-body-2 text-medium-emphasis">Frontend</v-list-item-title>
                <template #append>
                  <span class="text-body-2 font-weight-medium">{{ frontendVersion }}</span>
                </template>
              </v-list-item>
              <v-list-item>
                <template #prepend>
                  <v-icon class="mr-3">mdi-server</v-icon>
                </template>
                <v-list-item-title class="text-body-2 text-medium-emphasis">Backend</v-list-item-title>
                <template #append>
                  <span class="text-body-2 font-weight-medium">{{ backendVersion }}</span>
                </template>
              </v-list-item>
            </v-list>
          </v-card-text>
        </v-card>
      </v-col>
    </v-row>
  </div>

  <!-- Create API Token dialog -->
  <v-dialog v-model="showCreateTokenDialog" max-width="560" scrollable @after-leave="resetTokenDialog">
    <v-card rounded="xl">
      <v-card-title class="pa-4 pb-2 d-flex align-center gap-2">
        <v-icon color="primary">mdi-key-plus</v-icon>
        Create API Token
      </v-card-title>

      <v-card-text v-if="!createdTokenValue">
        <v-text-field
          v-model="newTokenName"
          label="Token name"
          placeholder="e.g. Home Assistant, Bambu sync"
          variant="outlined"
          density="compact"
          autofocus
          @keydown.enter="createToken"
        />

        <div class="d-flex align-center flex-wrap gap-2 mb-2">
          <span class="text-subtitle-2">Permissions</span>
          <v-spacer />
          <v-chip
            v-for="preset in tokenPresets"
            :key="preset.label"
            size="small"
            variant="tonal"
            prepend-icon="mdi-auto-fix"
            @click="applyTokenPreset(preset)"
          >
            {{ preset.label }}
          </v-chip>
        </div>
        <p class="text-caption text-medium-emphasis mb-2">
          A token can do only what it is given here, and you can give only what your own role allows.
        </p>

        <div v-for="g in permissionGroups" :key="g.group" class="mb-2">
          <div class="text-body-2 font-weight-medium">{{ g.label }}</div>
          <div class="d-flex flex-wrap">
            <v-checkbox
              v-for="p in g.permissions"
              :key="p"
              v-model="newTokenPermissions"
              :value="p"
              :label="p.split(':')[1]"
              :disabled="!mayGrant(p)"
              density="compact"
              hide-details
              class="mr-3"
            />
          </div>
        </div>
        <v-alert v-if="!newTokenPermissions.length" type="warning" variant="tonal" density="compact" class="mt-2">
          A token with no permissions is refused on every request.
        </v-alert>
      </v-card-text>

      <v-card-text v-else>
        <v-alert type="warning" variant="tonal" density="compact" class="mb-3">
          Copy this token now — it will not be shown again.
        </v-alert>
        <v-card variant="tonal" color="surface-variant" rounded="lg">
          <v-card-text class="pa-3">
            <div class="d-flex align-center gap-2">
              <code class="text-body-2 flex-grow-1" style="word-break: break-all; font-size: 0.78rem">{{ createdTokenValue }}</code>
              <v-btn
                :icon="tokenCopied ? 'mdi-check' : 'mdi-content-copy'"
                :color="tokenCopied ? 'success' : undefined"
                size="x-small"
                variant="text"
                @click="copyCreatedToken"
              />
            </div>
          </v-card-text>
        </v-card>
      </v-card-text>

      <v-card-actions class="pa-4 pt-0">
        <v-spacer />
        <v-btn variant="text" @click="showCreateTokenDialog = false">{{ createdTokenValue ? 'Done' : 'Cancel' }}</v-btn>
        <v-btn v-if="!createdTokenValue" color="primary" :disabled="!newTokenName.trim()" :loading="creatingToken" @click="createToken">Create</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script setup>
import { ref, reactive, computed, watch, onMounted } from 'vue';
import apiClient from '@/services/apiClient';
import { useAuthStore } from '@/store/auth';
import { useUiStore } from '@/store/ui';
import { useEsp32DeviceStore } from '@/store/esp32Devices';

const authStore = useAuthStore();
const uiStore = useUiStore();
const esp32Store = useEsp32DeviceStore();

// ── Version info ───────────────────────────────────────────────────────────────
const frontendVersion = import.meta.env.VITE_APP_VERSION || 'dev';
const backendVersion = ref('…');

const username = ref(authStore.user?.username || '');
const email = ref(authStore.user?.email || '');

// ── Display prefs ─────────────────────────────────────────────────────────────
const tableGroupBy = ref(authStore.preferences.tableGroupBy ?? 'material');
const groupByOptions = [
  { label: 'Material', value: 'material' },
  { label: 'Brand',    value: 'brand' },
  { label: 'Disabled', value: 'none' },
];

async function saveDisplayPrefs() {
  await authStore.updatePreferences({ tableGroupBy: tableGroupBy.value });
  uiStore.notify({ message: 'Display preferences saved', type: 'success' });
}

// ── Scan & Scale prefs ────────────────────────────────────────────────────────
const defaultScaleId = ref(authStore.preferences.defaultScaleId ?? null);
const autoOpenOnScale = ref(authStore.preferences.autoOpenOnScale ?? true);

// Preferences may still be loading when this component mounts (async restoreSession).
// Keep local refs in sync so the selects populate once preferences arrive.
watch(() => authStore.preferences.defaultScaleId, (val) => { defaultScaleId.value = val ?? null; });
watch(() => authStore.preferences.autoOpenOnScale, (val) => { autoOpenOnScale.value = val ?? true; });

const scaleHolders = computed(() => {
  const items = [];
  for (const device of esp32Store.devices) {
    for (const holder of (device.spoolHolders ?? [])) {
      items.push({ spoolHolderId: holder.spoolHolderId, label: `${device.name} — ${holder.name}` });
    }
  }
  return items;
});

async function saveScalePrefs() {
  await authStore.updatePreferences({ defaultScaleId: defaultScaleId.value, autoOpenOnScale: autoOpenOnScale.value });
  uiStore.notify({ message: 'Scale preferences saved', type: 'success' });
}
// ── API Tokens ────────────────────────────────────────────────────────────────
const apiTokens = ref([]);
const showCreateTokenDialog = ref(false);
const newTokenName = ref('');
const createdTokenValue = ref(null);
const creatingToken = ref(false);
const tokenCopied = ref(false);
const newTokenPermissions = ref([]);
const permissionGroups = ref([]);

// What a token for a known integration needs. The Prusa Connect module keeps
// the inventory (spools, filament types, locations) and reports the printers
// it follows, with the spool in each slot.
const tokenPresets = [
  {
    label: 'Prusa Connect',
    name: 'Prusa Connect',
    permissions: [
      'spools:view', 'spools:create', 'spools:edit', 'spools:delete',
      'filament_types:view', 'filament_types:create', 'filament_types:edit', 'filament_types:delete',
      'storage:view', 'storage:create', 'storage:edit', 'storage:delete',
      'printers:view', 'printers:edit',
    ],
  },
];

// The server refuses a permission the creator does not hold; the dialog
// greys it out first. A super-admin holds every permission.
function mayGrant(permission) {
  return authStore.hasPermission(permission);
}

function applyTokenPreset(preset) {
  if (!newTokenName.value.trim()) newTokenName.value = preset.name;
  newTokenPermissions.value = preset.permissions.filter(mayGrant);
}

function resetTokenDialog() {
  newTokenName.value = '';
  newTokenPermissions.value = [];
  createdTokenValue.value = null;
}

async function loadTokens() {
  try {
    const { data } = await apiClient.get('/api-tokens');
    apiTokens.value = data;
  } catch {
    // non-fatal — section simply stays empty
  }
}

async function loadPermissionGroups() {
  try {
    const { data } = await apiClient.get('/roles/permissions');
    permissionGroups.value = data;
  } catch {
    // non-fatal — the dialog then offers only the presets
  }
}

async function createToken() {
  if (!newTokenName.value.trim() || creatingToken.value) return;
  creatingToken.value = true;
  try {
    const { data } = await apiClient.post('/api-tokens', {
      name: newTokenName.value.trim(),
      permissions: newTokenPermissions.value,
    });
    createdTokenValue.value = data.token;
    await loadTokens();
  } catch (err) {
    const message = err?.response?.data?.message ?? 'Failed to create token';
    uiStore.notify({ message, type: 'error' });
  } finally {
    creatingToken.value = false;
  }
}

async function revokeToken(tokenId) {
  try {
    await apiClient.delete(`/api-tokens/${tokenId}`);
    await loadTokens();
    uiStore.notify({ message: 'Token revoked', type: 'success' });
  } catch {
    uiStore.notify({ message: 'Failed to revoke token', type: 'error' });
  }
}

function copyCreatedToken() {
  if (!createdTokenValue.value) return;
  navigator.clipboard.writeText(createdTokenValue.value);
  tokenCopied.value = true;
  setTimeout(() => { tokenCopied.value = false; }, 2000);
}

const integrations = ref([]);
const currentPassword = ref('');
const newPassword = ref('');
const confirmPassword = ref('');
const showPw = ref(false);
const changingPw = ref(false);

// OIDC config state
const oidcForm = reactive({ enabled: false, issuer: '', clientId: '', clientSecret: '' });
const showOidcSecret = ref(false);
const oidcSecretPlaceholder = ref('');
const savingOidc = ref(false);
const oidcSaveSuccess = ref(false);
const callbackCopied = ref(false);

const oidcCallbackUrl = computed(() => `${window.location.origin}/api/v1/auth/oidc/callback`);

// Self-service registration (public POST /users/register), off by default.
const canEditSettings = computed(() => authStore.hasPermission('settings:edit'));
const registrationEnabled = ref(false);
const savingRegistration = ref(false);

async function saveRegistration(value) {
  savingRegistration.value = true;
  try {
    const { data } = await apiClient.put('/settings/registration', { registrationEnabled: !!value });
    registrationEnabled.value = data.registrationEnabled === true;
    uiStore.notify({
      message: registrationEnabled.value ? 'Registration opened' : 'Registration closed',
      type: 'success',
    });
  } catch (err) {
    registrationEnabled.value = !value;
    uiStore.notify({ message: err.response?.data?.message || 'Failed to save registration setting', type: 'error' });
  } finally {
    savingRegistration.value = false;
  }
}

function copyCallbackUrl() {
  navigator.clipboard.writeText(oidcCallbackUrl.value);
  callbackCopied.value = true;
  setTimeout(() => { callbackCopied.value = false; }, 2000);
}

onMounted(async () => {
  esp32Store.fetchDevices();
  loadTokens();
  loadPermissionGroups();

  fetch('/api/version').then(r => r.json()).then(data => {
    backendVersion.value = data.version || 'dev';
  }).catch(() => {
    backendVersion.value = 'unavailable';
  });

  const { data } = await apiClient.get('/integrations/types');
  integrations.value = data;

  if (canEditSettings.value) {
    try {
      const { data: reg } = await apiClient.get('/settings/registration');
      registrationEnabled.value = reg.registrationEnabled === true;
    } catch {
      // leave the switch off
    }
  }

  if (authStore.isAdmin) {
    try {
      const { data: cfg } = await apiClient.get('/auth/oidc-config');
      if (cfg) {
        oidcForm.enabled = cfg.enabled;
        oidcForm.issuer = cfg.issuer;
        oidcForm.clientId = cfg.clientId;
        // clientSecret always comes back masked — keep placeholder
        oidcSecretPlaceholder.value = cfg.clientSecret ? '••••••' : '';
      }
    } catch {
      // no OIDC config yet — leave form blank
    }
  }
});

async function saveProfile() {
  await apiClient.put('/users/me', { username: username.value, email: email.value });
  await authStore.fetchMe();
  uiStore.notify({ message: 'Profile updated', type: 'success' });
}

async function changePassword() {
  if (newPassword.value !== confirmPassword.value) return;
  changingPw.value = true;
  try {
    const body = { password: newPassword.value };
    if (currentPassword.value) body.currentPassword = currentPassword.value;
    await apiClient.put('/users/me', body);
    currentPassword.value = '';
    newPassword.value = '';
    confirmPassword.value = '';
    await authStore.fetchMe();
    uiStore.notify({ message: 'Password updated', type: 'success' });
  } catch (err) {
    uiStore.notify({ message: err.response?.data?.message || 'Password update failed', type: 'error' });
  } finally {
    changingPw.value = false;
  }
}

async function uploadIntegration(event) {
  const file = event.target.files[0];
  if (!file) return;
  const formData = new FormData();
  formData.append('config', file);
  await apiClient.post('/integrations/upload-config', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  const { data } = await apiClient.get('/integrations/types');
  integrations.value = data;
  uiStore.notify({ message: 'Integration installed', type: 'success' });
}

async function saveOidcConfig() {
  savingOidc.value = true;
  oidcSaveSuccess.value = false;
  try {
    await apiClient.put('/auth/oidc-config', {
      issuer: oidcForm.issuer,
      clientId: oidcForm.clientId,
      clientSecret: oidcForm.clientSecret,
      enabled: oidcForm.enabled,
    });
    // Mask secret again after save
    oidcSecretPlaceholder.value = '••••••';
    oidcForm.clientSecret = '';
    oidcSaveSuccess.value = true;
    uiStore.notify({ message: 'SSO configuration saved', type: 'success' });
  } catch {
    uiStore.notify({ message: 'Failed to save SSO configuration', type: 'error' });
  } finally {
    savingOidc.value = false;
  }
}
</script>
