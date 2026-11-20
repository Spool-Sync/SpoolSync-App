<template>
  <div>
    <!-- Header -->
    <div class="d-flex align-center mb-4 gap-2">
      <v-btn icon="mdi-arrow-left" variant="text" @click="$router.back()" />
      <h1 class="text-h5 font-weight-bold ml-1">
        {{ printer?.name ?? "Printer Detail" }}
      </h1>
      <v-chip
        v-if="printer?.prusaProxy?.enabled"
        :color="prusaProxyColor"
        variant="flat"
        label
        class="ml-3"
      >
        <v-icon start :icon="prusaProxyIcon" />
        {{ prusaProxyLabel }}
        <v-tooltip activator="parent" location="bottom" :text="prusaProxyTip" />
      </v-chip>
      <v-spacer />
      <template v-if="printer">
        <!-- Firmware: jump to the updater. Badged when a newer build is out. -->
        <v-tooltip
          v-if="isConnectServer"
          location="bottom"
          :text="firmwareUpdateBadge ? `Firmware ${firmwareUpdateBadge.latestVersion} available` : 'Firmware'"
        >
          <template #activator="{ props: tip }">
            <v-badge
              :model-value="!!firmwareUpdateBadge"
              color="info"
              dot
              location="top end"
            >
              <v-btn
                v-bind="tip"
                variant="icon"
                icon="mdi-flash"
                class="mr-2"
                @click="revealFirmwareUpdater"
              />
            </v-badge>
          </template>
        </v-tooltip>
        <v-btn
          variant="icon"
          prepend-icon="mdi-pencil"
          class="mr-2"
          @click="editDialog = true"
        ></v-btn>
      </template>
    </div>

    <template v-if="printer">
      <!-- ── Hero ──────────────────────────────────────────────────────── -->
      <v-row dense class="mb-4">
        <!-- Camera / image -->
        <v-col cols="12" md="7">
          <div
            class="hero-camera"
            :class="`hero-camera--${printer.status.toLowerCase()}`"
          >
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
                <v-icon size="36" color="error" class="mb-1"
                  >mdi-camera-off</v-icon
                >
                <div class="text-caption text-medium-emphasis">
                  Stream unavailable
                </div>
              </div>
            </div>
            <div v-else class="camera-placeholder">
              <v-icon size="72" class="placeholder-icon">mdi-printer-3d</v-icon>
              <div
                v-if="printer.cameraUrl"
                class="text-caption text-medium-emphasis mt-2"
              >
                <v-progress-circular
                  size="14"
                  width="2"
                  indeterminate
                  class="mr-1"
                />Connecting…
              </div>
            </div>

            <!-- Print progress pinned to bottom -->
            <div
              v-if="printer.status === 'PRINTING'"
              class="print-progress-bar"
            >
              <v-progress-linear
                :model-value="printer.currentJobDetails?.progress || 0"
                color="primary"
                height="4"
                rounded
              />
            </div>
          </div>
        </v-col>

        <!-- Printer info panel -->
        <v-col cols="12" md="5">
          <v-card rounded="xl" height="100%" class="d-flex flex-column">
            <v-card-text class="flex-grow-1">
              <!-- Status chips -->
              <div class="d-flex flex-wrap ga-2 mb-4">
                <PrinterStatusChip
                  :status="printer.status"
                  :printer-type="printer.type"
                />
                <v-chip
                  v-if="printer.features?.includes('spoolsync_settings')"
                  color="teal"
                  variant="tonal"
                  prepend-icon="mdi-link-variant"
                  size="small"
                >
                  SpoolSync Active
                </v-chip>
              </div>

              <div class="text-caption text-medium-emphasis mb-1">
                {{ printer.type }}
              </div>
              <div class="d-flex flex-wrap ga-1 mb-4">
                <v-chip
                  v-if="printer.connectionDetails?.printerModel"
                  size="x-small"
                  variant="tonal"
                  color="blue-grey"
                  prepend-icon="mdi-printer-3d"
                >
                  {{ printer.connectionDetails.printerModel }}
                </v-chip>
                <v-chip
                  v-if="printer.connectionDetails?.firmwareVersion || printer.connectionDetails?.firmware"
                  size="x-small"
                  variant="tonal"
                  color="blue-grey"
                  prepend-icon="mdi-chip"
                >
                  {{ printer.connectionDetails.firmwareVersion ?? printer.connectionDetails.firmware }}
                </v-chip>
                <v-chip
                  v-if="printer.connectionDetails?.serialNumber"
                  size="x-small"
                  variant="tonal"
                  color="blue-grey"
                  prepend-icon="mdi-identifier"
                >
                  {{ printer.connectionDetails.serialNumber }}
                </v-chip>
              </div>

              <!-- Current job -->
              <template v-if="(printer.status === 'PRINTING' || printer.status === 'PAUSED') && printer.currentJobDetails">
                <div class="text-caption text-medium-emphasis text-uppercase font-weight-bold mb-2 letter-spacing-wide">
                  Current Job
                </div>

                <!-- Side-by-side: tall thumbnail left, details right -->
                <div class="d-flex ga-3 align-stretch">

                  <!-- Thumbnail -->
                  <v-img
                    v-if="printer.currentJobDetails.storagePath"
                    :src="`/api/v1/printers/${printer.printerId}/files/thumbnail?path=${encodeURIComponent(printer.currentJobDetails.storagePath)}&token=${cameraToken}`"
                    width="100"
                    class="rounded flex-shrink-0 job-thumb"
                    cover
                  >
                    <template #error><div class="job-thumb bg-surface-variant rounded" /></template>
                  </v-img>
                  <div v-else class="job-thumb bg-surface-variant rounded flex-shrink-0 d-flex align-center justify-center">
                    <v-icon size="28" color="medium-emphasis">mdi-printer-3d</v-icon>
                  </div>

                  <!-- Details column -->
                  <div class="flex-grow-1 d-flex flex-column justify-space-between" style="min-width:0">

                    <!-- File name -->
                    <div class="text-body-2 font-weight-medium text-truncate mb-1">
                      {{ printer.currentJobDetails.fileName || "Unnamed job" }}
                    </div>

                    <!-- Temps -->
                    <div class="d-flex flex-column ga-1 mb-1">
                      <div v-if="printer.currentJobDetails.tempNozzle != null" class="job-stat">
                        <v-icon size="13" color="orange" class="mr-1">mdi-thermometer</v-icon>
                        <span class="text-caption">
                          <strong>{{ printer.currentJobDetails.tempNozzle.toFixed(0) }}°</strong>
                          <span class="text-medium-emphasis"> / {{ printer.currentJobDetails.targetNozzle?.toFixed(0) ?? '—' }}°</span>
                          <span class="text-medium-emphasis ml-1">nozzle</span>
                        </span>
                      </div>
                      <div v-if="printer.currentJobDetails.tempBed != null" class="job-stat">
                        <v-icon size="13" color="deep-orange" class="mr-1">mdi-heat-wave</v-icon>
                        <span class="text-caption">
                          <strong>{{ printer.currentJobDetails.tempBed.toFixed(0) }}°</strong>
                          <span class="text-medium-emphasis"> / {{ printer.currentJobDetails.targetBed?.toFixed(0) ?? '—' }}°</span>
                          <span class="text-medium-emphasis ml-1">bed</span>
                        </span>
                      </div>
                      <div v-if="printer.currentJobDetails.axisZ != null" class="job-stat">
                        <v-icon size="13" color="blue" class="mr-1">mdi-arrow-up-bold</v-icon>
                        <span class="text-caption">Z <strong>{{ printer.currentJobDetails.axisZ.toFixed(1) }}</strong> mm</span>
                      </div>
                      <div v-if="printer.currentJobDetails.speed != null && printer.currentJobDetails.speed !== 100" class="job-stat">
                        <v-icon size="13" color="purple" class="mr-1">mdi-speedometer</v-icon>
                        <span class="text-caption"><strong>{{ printer.currentJobDetails.speed }}%</strong> speed</span>
                      </div>
                      <div v-if="printer.currentJobDetails.flow != null && printer.currentJobDetails.flow !== 100" class="job-stat">
                        <v-icon size="13" color="teal" class="mr-1">mdi-water-outline</v-icon>
                        <span class="text-caption"><strong>{{ printer.currentJobDetails.flow }}%</strong> flow</span>
                      </div>
                    </div>

                    <!-- Time -->
                    <div class="text-caption text-medium-emphasis">
                      <span v-if="printer.currentJobDetails?.timePrinting">{{ formatTime(printer.currentJobDetails.timePrinting) }} elapsed</span>
                      <span v-if="printer.currentJobDetails?.timePrinting && printer.currentJobDetails?.timeRemaining"> · </span>
                      <span v-if="printer.currentJobDetails?.timeRemaining">{{ formatTime(printer.currentJobDetails.timeRemaining) }} left</span>
                    </div>
                  </div>
                </div>

                <!-- Progress bar -->
                <v-progress-linear
                  :model-value="printer.currentJobDetails?.progress || 0"
                  color="primary"
                  height="5"
                  rounded
                  class="mt-3 mb-1"
                />
                <div class="text-caption text-medium-emphasis">
                  {{ (printer.currentJobDetails?.progress || 0).toFixed(1) }}% complete
                </div>

                <!-- Filament change countdown -->
                <v-alert
                  v-if="printer.currentJobDetails.filamentChangeIn != null"
                  type="warning"
                  variant="tonal"
                  density="compact"
                  class="text-caption mt-2"
                  icon="mdi-swap-horizontal"
                >
                  Filament change in {{ formatTime(printer.currentJobDetails.filamentChangeIn) }}
                </v-alert>
              </template>
              <div v-else class="d-flex flex-column align-center justify-center py-4 text-medium-emphasis ga-1">
                <v-icon size="36" style="opacity:0.3">mdi-printer-3d</v-icon>
                <span class="text-body-2">Ready</span>
              </div>

              <!-- Print controls -->
              <template v-if="printer.status === 'PRINTING' || printer.status === 'PAUSED'">
                <v-divider class="my-3" />
                <div class="d-flex flex-wrap ga-2">
                  <!-- Tune -->
                  <v-btn
                    size="small"
                    variant="tonal"
                    prepend-icon="mdi-tune"
                    :loading="tuneDialogLoading"
                    @click="openTuneDialog"
                  >Tune</v-btn>

                  <!-- Pause / Resume / Skip heat soak -->
                  <v-btn
                    v-if="printer.status === 'PRINTING'"
                    size="small"
                    variant="tonal"
                    :color="isHeatSoaking ? 'info' : 'warning'"
                    :prepend-icon="isHeatSoaking ? 'mdi-fast-forward' : 'mdi-pause'"
                    :loading="jobActionLoading === 'pause'"
                    @click="isHeatSoaking ? handleSkipHeatSoak() : handlePause()"
                  >{{ isHeatSoaking ? 'Skip Heat Soaking' : 'Pause' }}</v-btn>
                  <v-btn
                    v-else-if="printer.status === 'PAUSED'"
                    size="small"
                    variant="tonal"
                    color="success"
                    :prepend-icon="isEarlyPause ? 'mdi-skip-forward' : 'mdi-play'"
                    :loading="jobActionLoading === 'resume'"
                    @click="handleResume"
                  >{{ isEarlyPause ? 'Skip Heat Soak' : 'Resume' }}</v-btn>

                  <!-- Stop -->
                  <v-btn
                    size="small"
                    variant="tonal"
                    color="error"
                    prepend-icon="mdi-stop"
                    :loading="jobActionLoading === 'stop'"
                    @click="stopConfirmDialog = true"
                  >Stop</v-btn>
                </div>

                <!-- Job action error -->
                <v-alert
                  v-if="jobActionError"
                  type="error"
                  variant="tonal"
                  density="compact"
                  class="mt-2 text-caption"
                  closable
                  @click:close="jobActionError = null"
                >{{ jobActionError }}</v-alert>
              </template>

              <!-- Recording mode — only for printers with a camera configured -->
              <template v-if="printer.cameraUrl">
                <v-divider class="my-3" />
                <div class="d-flex align-center justify-space-between ga-3">
                  <div class="d-flex align-center ga-2">
                    <div>
                      <div class="text-body-2 font-weight-medium">Recording</div>
                      <div class="text-caption text-medium-emphasis">{{ recordingModeHint }}</div>
                    </div>
                    <!-- Frame counter badge for an active timelapse -->
                    <v-chip
                      v-if="recordingMode === 'TIMELAPSE' && printer.timelapseConfig?.frameCount > 0"
                      size="x-small"
                      color="primary"
                      variant="tonal"
                      prepend-icon="mdi-camera"
                    >
                      {{ printer.timelapseConfig.frameCount }} frame{{ printer.timelapseConfig.frameCount === 1 ? '' : 's' }}
                    </v-chip>
                  </div>
                  <v-select
                    :model-value="recordingMode"
                    :items="recordingModeItems"
                    variant="outlined"
                    density="compact"
                    hide-details
                    :loading="timelapseToggling"
                    style="max-width: 160px"
                    @update:model-value="setRecordingMode"
                  />
                </div>

                <!-- Firmware mirror error -->
                <v-alert
                  v-if="timelapseFirmwareError"
                  type="warning"
                  variant="tonal"
                  density="compact"
                  class="mt-2 text-caption"
                  closable
                  @click:close="timelapseFirmwareError = null"
                >
                  {{ timelapseFirmwareError }}
                </v-alert>

                <!-- Mode explainer -->
                <v-alert
                  v-if="recordingMode !== 'DISABLED' && recordingModeDetail"
                  type="info"
                  variant="tonal"
                  density="compact"
                  class="mt-2 text-caption"
                  icon="mdi-information-outline"
                >
                  {{ recordingModeDetail }}
                </v-alert>
              </template>

              <!-- Manual control — connect_server printers, only while idle (not printing) -->
              <template v-if="showManualControl">
                <v-divider class="my-3" />
                <div class="text-caption text-medium-emphasis text-uppercase font-weight-bold mb-2 letter-spacing-wide">
                  Manual Control
                </div>

                <!-- Click-to-move XY bed pad + vertical Z height slider -->
                <div class="d-flex ga-3 mb-2">
                  <div class="flex-grow-1">
                    <div
                      class="ss-xy-pad"
                      :class="{ 'ss-xy-pad--busy': !!manualLoading }"
                      :style="{ aspectRatio: `${bedSize.x} / ${bedSize.y}` }"
                      @click="manualLoading ? null : onPadClick($event)"
                    >
                      <span
                        v-if="padTarget"
                        class="ss-xy-pad__dot"
                        :style="{ left: padTarget.left + '%', top: padTarget.top + '%' }"
                      />
                      <span class="ss-xy-pad__hint">click to move&nbsp;XY</span>
                    </div>
                    <div class="d-flex justify-space-between text-caption text-medium-emphasis mt-1">
                      <span>X0,Y0</span>
                      <span v-if="padTarget">→ X{{ padTarget.x }} Y{{ padTarget.y }}</span>
                      <span>{{ bedSize.x }}×{{ bedSize.y }}</span>
                    </div>
                  </div>
                  <div class="d-flex flex-column align-center" style="width: 52px">
                    <div class="text-caption font-weight-medium">Z</div>
                    <v-slider
                      v-model="zHeight"
                      direction="vertical"
                      :min="0"
                      :max="bedSize.z"
                      :step="1"
                      :disabled="!!manualLoading"
                      hide-details
                      density="compact"
                      color="primary"
                      class="flex-grow-1 my-1"
                      @end="onZSlider"
                    />
                    <div class="text-caption">{{ Math.round(zHeight) }}</div>
                  </div>
                </div>
                <div class="text-caption text-medium-emphasis mb-1">
                  Absolute moves — Home first if the axes aren't homed.
                </div>

                <!-- Home + (optional) extrude/retract -->
                <div class="d-flex flex-wrap align-center ga-1 mb-1">
                  <v-tooltip location="top" text="Home all axes (G28)">
                    <template #activator="{ props: tip }">
                      <v-btn
                        v-bind="tip"
                        size="x-small"
                        variant="outlined"
                        prepend-icon="mdi-home"
                        :loading="manualLoading === 'home'"
                        :disabled="!!manualLoading"
                        @click="manualHome()"
                      >Home</v-btn>
                    </template>
                  </v-tooltip>
                  <v-tooltip location="top" text="Retract 5 mm">
                    <template #activator="{ props: tip }">
                      <v-btn
                        v-bind="tip"
                        size="x-small"
                        variant="outlined"
                        icon="mdi-arrow-collapse-up"
                        :loading="manualLoading === 'move-E--5'"
                        :disabled="!!manualLoading"
                        @click="manualMove('E', -5)"
                      />
                    </template>
                  </v-tooltip>
                  <v-tooltip location="top" text="Extrude 5 mm">
                    <template #activator="{ props: tip }">
                      <v-btn
                        v-bind="tip"
                        size="x-small"
                        variant="outlined"
                        icon="mdi-arrow-collapse-down"
                        :loading="manualLoading === 'move-E-5'"
                        :disabled="!!manualLoading"
                        @click="manualMove('E', 5)"
                      />
                    </template>
                  </v-tooltip>
                </div>

                <!-- Toolchanger: pick up / park a tool (XL etc. — not for MMU) -->
                <div v-if="isToolchanger" class="d-flex flex-wrap align-center ga-1 mt-1">
                  <div class="text-caption text-medium-emphasis mr-1">Tool</div>
                  <v-btn
                    v-for="n in toolCount"
                    :key="n"
                    size="x-small"
                    variant="outlined"
                    :loading="manualLoading === `tool-${n - 1}`"
                    :disabled="!!manualLoading"
                    @click="manualSelectTool(n - 1)"
                  >{{ n }}</v-btn>
                  <v-tooltip location="top" text="Park / drop off the current tool">
                    <template #activator="{ props: tip }">
                      <v-btn
                        v-bind="tip"
                        size="x-small"
                        variant="outlined"
                        prepend-icon="mdi-arrow-down-bold-box-outline"
                        :loading="manualLoading === 'park'"
                        :disabled="!!manualLoading"
                        @click="manualPark()"
                      >Park</v-btn>
                    </template>
                  </v-tooltip>
                </div>

                <!-- Manual control error -->
                <v-alert
                  v-if="manualError"
                  type="error"
                  variant="tonal"
                  density="compact"
                  class="mt-2 text-caption"
                  closable
                  @click:close="manualError = null"
                >{{ manualError }}</v-alert>
              </template>
            </v-card-text>

            <!-- Reload progress banner -->
            <v-alert
              v-if="printer.reloadJobState?.status === 'reloading'"
              type="info"
              variant="tonal"
              density="compact"
              border="start"
              class="mx-3 mb-3"
            >
              <div class="d-flex align-center ga-2 mb-1">
                <div
                  v-if="printer.reloadJobState.currentColor"
                  class="rounded-circle flex-shrink-0"
                  :style="{
                    width: '20px',
                    height: '20px',
                    background: printer.reloadJobState.currentColor,
                    border: '2px solid rgba(255,255,255,0.4)',
                  }"
                />
                <div>
                  <div class="text-caption font-weight-bold">
                    {{
                      printer.reloadJobState.isUnload
                        ? "Unloading"
                        : printer.reloadJobState.isReplace
                          ? "Replacing"
                          : "Loading"
                    }}
                    Tool {{ (printer.reloadJobState.currentTool ?? 0) + 1 }}
                    <v-chip size="x-small" variant="tonal" class="ml-1">
                      {{ printer.reloadJobState.done }}/{{
                        printer.reloadJobState.total
                      }}
                    </v-chip>
                  </div>
                  <div class="text-caption text-medium-emphasis">
                    {{
                      [
                        printer.reloadJobState.currentBrand,
                        printer.reloadJobState.currentSpoolName,
                      ]
                        .filter(Boolean)
                        .join(" ") || "…"
                    }}
                    · {{ printer.reloadJobState.currentMaterial ?? "…" }}
                  </div>
                </div>
              </div>
              <v-progress-linear indeterminate rounded height="3" />
            </v-alert>

            <!-- Live filament-operation dialog: the printer's load/unload wizard,
                 driveable from here (reflects the printer's real FSM state). -->
            <v-alert
              v-if="filamentOp.active"
              type="warning"
              variant="tonal"
              density="compact"
              border="start"
              class="mx-3 mb-3"
            >
              <div class="text-caption font-weight-bold mb-1">
                {{ filamentOpPhaseLabel }}
              </div>
              <div v-if="filamentOp.buttons.length" class="d-flex flex-wrap ga-1">
                <v-btn
                  v-for="btn in filamentOp.buttons"
                  :key="btn"
                  size="small"
                  variant="flat"
                  :color="dialogBtnColor(btn)"
                  :loading="dialogBusy === btn"
                  :disabled="!!dialogBusy"
                  @click="respondDialog(btn)"
                >{{ dialogBtnLabel(btn) }}</v-btn>
              </div>
              <div v-else class="d-flex align-center ga-2 text-caption text-medium-emphasis">
                <v-progress-circular indeterminate size="14" width="2" />
                Working — no action needed
              </div>
              <v-alert
                v-if="dialogError"
                type="error"
                variant="tonal"
                density="compact"
                class="mt-2 text-caption"
                closable
                @click:close="dialogError = null"
              >{{ dialogError }}</v-alert>
            </v-alert>
          </v-card>
        </v-col>
      </v-row>

      <!-- ── Spool Holders ──────────────────────────────────────────────── -->
      <v-card rounded="xl" class="mb-4">
        <v-card-title class="pa-4 pb-3 d-flex align-center flex-wrap gap-2">
          <span class="text-subtitle-1 font-weight-bold">Spool Holders</span>
          <v-spacer />
          <v-btn
            v-if="hasStagedSlots"
            size="small"
            color="success"
            variant="tonal"
            prepend-icon="mdi-reload"
            :loading="reloading"
            @click="handleBeginReload"
          >
            Begin Reload
          </v-btn>
          <template v-if="!hasFilamentReload">
            <div class="d-flex align-center ga-2">
              <v-text-field
                v-model.number="holderCount"
                type="number"
                density="compact"
                variant="outlined"
                hide-details
                style="width: 80px"
                min="0"
                max="16"
              />
              <v-btn
                size="small"
                color="primary"
                variant="tonal"
                :loading="settingCount"
                @click="applyHolderCount"
              >
                Set
              </v-btn>
            </div>
          </template>
          <span v-else class="text-caption text-medium-emphasis">
            {{ printer.spoolHolders.length }} slot{{
              printer.spoolHolders.length === 1 ? "" : "s"
            }}
            (auto-detected)
          </span>
        </v-card-title>

        <v-divider />

        <v-card-text
          v-if="printer.spoolHolders.length === 0"
          class="text-center text-medium-emphasis py-10"
        >
          <v-icon size="48" class="mb-2">mdi-tray</v-icon>
          <div>Set the holder count above to get started</div>
        </v-card-text>

        <div v-else class="holder-grid pa-3">
          <div
            v-for="holder in sortedHolders"
            :key="holder.spoolHolderId"
            class="holder-card"
            :class="{
              'holder-card--active': holder.spoolHolderId === activeHolderId,
              'holder-card--empty': !holder.associatedSpool && !printerPresent(holder),
            }"
          >
            <!-- Color strip (rainbow 'color wheel' when filament is present but
                 its color is unknown) -->
            <div
              class="holder-color-strip"
              :class="{ 'holder-color-strip--unknown': slotColorUnknown(holder) }"
              :style="{
                background: slotColorUnknown(holder)
                  ? undefined
                  : (slotColorHex(holder) || 'rgba(var(--v-border-color), 0.15)'),
              }"
            />

            <div class="holder-body">
              <!-- Name + active badge -->
              <div class="d-flex align-center justify-space-between mb-2">
                <div class="d-flex align-center ga-1">
                  <v-icon
                    v-if="holder.spoolHolderId === activeHolderId"
                    size="14"
                    class="text-primary"
                  >
                    mdi-printer-3d-nozzle-outline
                  </v-icon>
                  <span class="text-body-2 font-weight-bold">{{
                    holder.name
                  }}</span>
                </div>
                <v-chip
                  v-if="holder.spoolHolderId === activeHolderId"
                  size="x-small"
                  color="primary"
                  variant="tonal"
                >
                  Active
                </v-chip>
              </div>

              <!-- Filament info -->
              <template v-if="holder.associatedSpool">
                <div class="text-caption font-weight-medium text-truncate">
                  {{ holder.associatedSpool.filamentType?.brand }}
                  {{ holder.associatedSpool.filamentType?.name }}
                </div>
                <div class="d-flex align-center ga-1 mt-0.5 mb-2">
                  <v-chip
                    v-if="holder.associatedSpool.filamentType?.material"
                    size="x-small"
                    variant="tonal"
                  >
                    {{ holder.associatedSpool.filamentType.material }}
                  </v-chip>
                  <v-chip
                    v-else
                    size="x-small"
                    variant="tonal"
                    color="warning"
                    prepend-icon="mdi-help-circle-outline"
                  >
                    Unknown material
                  </v-chip>
                  <v-chip
                    v-if="holder.associatedSpool.filamentType?.color"
                    size="x-small"
                    variant="tonal"
                  >
                    {{ holder.associatedSpool.filamentType.color }}
                  </v-chip>
                  <v-chip
                    v-else
                    size="x-small"
                    variant="tonal"
                    color="warning"
                    prepend-icon="mdi-palette-outline"
                  >
                    Unknown color
                  </v-chip>
                </div>

                <!-- Weight -->
                <div class="text-caption text-medium-emphasis mb-1">
                  {{ remainingGrams(holder) }}g remaining
                </div>
                <v-progress-linear
                  :model-value="weightPct(holder)"
                  :color="weightColor(holder)"
                  height="4"
                  rounded
                  class="mb-3"
                />

                <!-- Staged pending indicator -->
                <div
                  v-if="holder.stagedSpool || holder.stagedEmpty"
                  class="d-flex align-center ga-1 mb-2"
                >
                  <v-chip
                    size="x-small"
                    :color="holder.stagedEmpty ? 'error' : 'success'"
                    variant="tonal"
                    :prepend-icon="
                      holder.stagedEmpty
                        ? 'mdi-tray-minus'
                        : 'mdi-clock-outline'
                    "
                    class="text-truncate"
                    style="max-width: 100%"
                  >
                    {{
                      holder.stagedEmpty
                        ? "Pending: Unload"
                        : `Pending: ${holder.stagedSpool.filamentType?.name ?? "?"}`
                    }}
                  </v-chip>
                  <v-btn
                    size="x-small"
                    variant="plain"
                    color="error"
                    icon="mdi-close"
                    density="compact"
                    @click="handleClearStaged(holder)"
                  />
                </div>
              </template>

              <!-- Loaded on the printer but no spool linked in SpoolSync -->
              <template v-else-if="printerPresent(holder)">
                <div class="text-caption font-weight-medium text-truncate">
                  Filament loaded
                </div>
                <div class="d-flex align-center ga-1 mt-0.5 mb-2">
                  <v-chip size="x-small" variant="tonal">
                    {{ slotMaterial(holder) || "Unknown material" }}
                  </v-chip>
                  <v-chip
                    v-if="!slotColorHex(holder)"
                    size="x-small"
                    variant="tonal"
                    color="warning"
                    prepend-icon="mdi-palette-outline"
                  >
                    Unknown color
                  </v-chip>
                </div>
                <div class="text-caption text-medium-emphasis mb-3 flex-grow-1">
                  No spool linked
                </div>
              </template>

              <div
                v-else
                class="text-caption text-medium-emphasis mb-3 flex-grow-1"
              >
                Empty
              </div>

              <!-- ESP32 link -->
              <div
                v-if="holder.esp32Device"
                class="text-caption text-blue-darken-2 mb-2"
              >
                <v-icon size="11" class="mr-1">mdi-chip</v-icon>
                {{ holder.esp32Device.name }} · Ch {{ holder.channel ?? "?" }}
              </div>

              <!-- Actions -->
              <div class="d-flex ga-1 justify-end">
                <template v-if="holder.associatedSpool">
                  <v-tooltip
                    v-if="hasFilamentReload"
                    location="top"
                    text="Stage next spool"
                  >
                    <template #activator="{ props: tip }">
                      <v-btn
                        v-bind="tip"
                        size="x-small"
                        variant="tonal"
                        color="success"
                        icon="mdi-swap-horizontal"
                        @click="openStageDialog(holder)"
                      />
                    </template>
                  </v-tooltip>
                  <v-tooltip v-if="!hasFilamentReload" location="top" text="Replace spool">
                    <template #activator="{ props: tip }">
                      <v-btn
                        v-bind="tip"
                        size="x-small"
                        variant="tonal"
                        color="primary"
                        icon="mdi-swap-horizontal"
                        @click="openAssignDialog(holder)"
                      />
                    </template>
                  </v-tooltip>
                  <v-tooltip location="top" text="Mark as unloaded">
                    <template #activator="{ props: tip }">
                      <v-btn
                        v-bind="tip"
                        size="x-small"
                        variant="tonal"
                        color="error"
                        icon="mdi-tray-minus"
                        @click="handleRemoveSpool(holder)"
                      />
                    </template>
                  </v-tooltip>
                </template>
                <!-- Loaded on the printer but not linked: offer Link + no-motion Unload -->
                <template v-else-if="printerPresent(holder)">
                  <v-tooltip location="top" text="Link a spool to this filament">
                    <template #activator="{ props: tip }">
                      <v-btn
                        v-bind="tip"
                        size="x-small"
                        variant="tonal"
                        color="primary"
                        icon="mdi-link-variant"
                        @click="openAssignDialog(holder)"
                      />
                    </template>
                  </v-tooltip>
                  <v-tooltip location="top" text="Mark as unloaded">
                    <template #activator="{ props: tip }">
                      <v-btn
                        v-bind="tip"
                        size="x-small"
                        variant="tonal"
                        color="error"
                        icon="mdi-tray-minus"
                        @click="handleRemoveSpool(holder)"
                      />
                    </template>
                  </v-tooltip>
                </template>
                <v-tooltip
                  v-else
                  location="top"
                  :text="hasFilamentReload ? 'Stage spool' : 'Load spool'"
                >
                  <template #activator="{ props: tip }">
                    <v-btn
                      v-bind="tip"
                      size="x-small"
                      variant="tonal"
                      color="primary"
                      icon="mdi-tray-plus"
                      @click="hasFilamentReload ? openStageDialog(holder) : openAssignDialog(holder)"
                    />
                  </template>
                </v-tooltip>
                <v-tooltip location="top" text="Configure holder">
                  <template #activator="{ props: tip }">
                    <v-btn
                      v-bind="tip"
                      size="x-small"
                      variant="tonal"
                      icon="mdi-cog"
                      @click="openConfigDialog(holder)"
                    />
                  </template>
                </v-tooltip>
              </div>

              <!-- Firmware direct commands (custom firmware + connect_server) -->
              <div
                v-if="hasDirectFilamentControl"
                class="d-flex ga-1 justify-end mt-1 pt-1 firmware-actions"
              >
                <v-tooltip location="top" text="Load filament">
                  <template #activator="{ props: tip }">
                    <v-btn
                      v-bind="tip"
                      size="x-small"
                      variant="outlined"
                      icon="mdi-arrow-collapse-down"
                      :loading="
                        holderFirmwareLoading[holder.spoolHolderId] === 'load'
                      "
                      @click.stop="firmwareLoad(holder)"
                    />
                  </template>
                </v-tooltip>
                <v-tooltip location="top" :text="isMmu ? 'Eject filament' : 'Unload filament'">
                  <template #activator="{ props: tip }">
                    <v-btn
                      v-bind="tip"
                      size="x-small"
                      variant="outlined"
                      :icon="isMmu ? 'mdi-eject' : 'mdi-arrow-collapse-up'"
                      :loading="
                        holderFirmwareLoading[holder.spoolHolderId] === 'unload'
                      "
                      @click.stop="firmwareUnload(holder)"
                    />
                  </template>
                </v-tooltip>
                <v-tooltip location="top" text="Change filament">
                  <template #activator="{ props: tip }">
                    <v-btn
                      v-bind="tip"
                      size="x-small"
                      variant="outlined"
                      icon="mdi-swap-vertical"
                      :loading="
                        holderFirmwareLoading[holder.spoolHolderId] === 'change'
                      "
                      @click.stop="firmwareChange(holder)"
                    />
                  </template>
                </v-tooltip>
              </div>
            </div>
          </div>
        </div>
      </v-card>

      <!-- ── Printer Files ────────────────────────────────────────────────── -->
      <v-card
        v-if="printer.features?.includes('file_print')"
        rounded="xl"
        class="mb-4 printer-files-card"
        :class="{ 'printer-files-card--dragover': printerFileDragOver }"
        @dragover.prevent="onPrinterFileDragOver"
        @dragleave="onPrinterFileDragLeave"
        @drop.prevent="onPrinterFileDrop"
      >
        <!-- Drop overlay -->
        <div v-if="printerFileDragOver" class="printer-drop-overlay">
          <v-icon size="40" color="primary" class="mb-2">mdi-upload</v-icon>
          <div class="text-body-1 font-weight-bold text-primary">Drop to upload to printer</div>
          <div class="text-caption text-medium-emphasis mt-1">.gcode and .bgcode</div>
        </div>

        <v-card-title class="pa-4 pb-2 d-flex align-center ga-2 text-subtitle-1 font-weight-bold">
          <v-icon size="20">mdi-file-code-outline</v-icon>
          Files on Printer
          <v-spacer />
          <v-btn
            size="small"
            variant="text"
            :loading="printerFilesLoading"
            icon="mdi-refresh"
            @click="refreshPrinterFiles"
          />
        </v-card-title>
        <v-divider />

        <v-card-text v-if="printerFilesLoading && printerFiles.length === 0" class="d-flex justify-center py-8">
          <v-progress-circular indeterminate size="32" color="primary" />
        </v-card-text>

        <v-card-text
          v-else-if="printerFilesError"
          class="text-center text-medium-emphasis py-6"
        >
          <v-icon size="32" color="error" class="mb-2">mdi-alert-circle-outline</v-icon>
          <div class="text-body-2">{{ printerFilesError }}</div>
        </v-card-text>

        <v-card-text
          v-else-if="printerFilesPending"
          class="text-center text-medium-emphasis py-8"
        >
          <v-progress-circular indeterminate size="24" color="primary" class="mb-3" />
          <div class="text-body-2">Waiting for printer to send file list…</div>
        </v-card-text>

        <v-card-text
          v-else-if="printerFiles.length === 0"
          class="text-center text-medium-emphasis py-8"
        >
          <v-icon size="36" class="mb-2" style="opacity:0.3">mdi-file-code-outline</v-icon>
          <div class="text-body-2">No files on this printer</div>
        </v-card-text>

        <v-alert
          v-if="fileActionError"
          type="error"
          variant="tonal"
          density="compact"
          closable
          class="ma-3 mb-0"
          @click:close="fileActionError = null"
        >{{ fileActionError }}</v-alert>

        <v-data-table
          v-else
          v-model:sort-by="printerFilesSortBy"
          :headers="printerFileHeaders"
          :items="printerFiles"
          :items-per-page="25"
          item-value="path"
          density="compact"
        >
          <template #item="{ item }">
            <tr>
              <!-- Thumbnail -->
              <td style="width:72px; padding:4px 8px;">
                <v-img
                  v-if="item.hasThumbnail && !item.name?.toLowerCase().endsWith('.bbf')"
                  :src="`/api/v1/printers/${printer.printerId}/files/thumbnail?path=${encodeURIComponent(item.path)}&token=${cameraToken}`"
                  width="64"
                  height="48"
                  cover
                  class="rounded"
                  style="cursor:zoom-in;"
                  @click="thumbnailDialogItem = item; thumbnailDialog = true"
                >
                  <template #error>
                    <div class="d-flex align-center justify-center fill-height bg-surface-variant rounded">
                      <v-icon size="20" color="medium-emphasis">mdi-image-off-outline</v-icon>
                    </div>
                  </template>
                </v-img>
                <div
                  v-else-if="item.name?.toLowerCase().endsWith('.bbf')"
                  class="d-flex align-center justify-center rounded"
                  style="width:64px;height:48px;background:rgba(255,160,0,0.15);"
                >
                  <v-icon size="28" color="amber-darken-2">mdi-chip</v-icon>
                </div>
                <div v-else class="d-flex align-center justify-center rounded bg-surface-variant" style="width:64px;height:48px;">
                  <v-icon size="20" color="medium-emphasis">mdi-file-code-outline</v-icon>
                </div>
              </td>

              <!-- Name -->
              <td>
                <div class="d-flex align-center ga-2">
                  <v-chip
                    size="x-small"
                    :color="item.name?.toLowerCase().endsWith('.bbf') ? 'amber-darken-2' : item.name?.endsWith('.bgcode') ? 'blue' : 'green'"
                    variant="tonal"
                    label
                  >
                    {{ item.name?.toLowerCase().endsWith('.bbf') ? 'fw' : item.name?.endsWith('.bgcode') ? 'bg' : 'gc' }}
                  </v-chip>
                  <span class="text-body-2 font-weight-medium text-truncate" style="max-width:240px">
                    {{ item.displayName }}
                  </span>
                </div>
              </td>

              <!-- Size -->
              <td class="text-caption text-medium-emphasis text-no-wrap">
                {{ item.size ? formatFileSize(item.size) : '—' }}
              </td>

              <!-- Modified -->
              <td class="text-caption text-medium-emphasis text-no-wrap">
                {{ item.timestamp ? formatDate(item.timestamp) : '—' }}
              </td>

              <!-- Per-tool filament columns -->
              <td v-for="t in maxPrinterFileTools" :key="`t${t}`" style="width:80px;">
                <v-chip
                  v-if="item.tools?.[t - 1]"
                  size="x-small"
                  variant="tonal"
                  :color="materialColor(item.tools[t - 1].material)"
                >
                  {{ item.tools[t - 1].material }}
                </v-chip>
                <span v-else class="text-medium-emphasis">—</span>
              </td>

              <!-- Actions -->
              <td style="text-align:right; white-space:nowrap;">
                <v-tooltip v-if="!item.name?.toLowerCase().endsWith('.bbf')" location="top" text="Print this file">
                  <template #activator="{ props: tip }">
                    <v-btn
                      v-bind="tip"
                      size="x-small"
                      color="primary"
                      variant="tonal"
                      icon="mdi-play"
                      :loading="printingFilePath === item.path"
                      @click="startFilePrint(item)"
                    />
                  </template>
                </v-tooltip>
                <v-tooltip v-if="item.name?.toLowerCase().endsWith('.bbf')" location="top" text="Flash firmware (printer will reboot)">
                  <template #activator="{ props: tip }">
                    <v-btn
                      v-bind="tip"
                      size="x-small"
                      color="amber-darken-2"
                      variant="tonal"
                      icon="mdi-lightning-bolt"
                      :loading="flashingFilePath === item.path"
                      @click="promptFlashFirmware(item)"
                    />
                  </template>
                </v-tooltip>
                <v-tooltip location="top" text="Delete from printer">
                  <template #activator="{ props: tip }">
                    <v-btn
                      v-bind="tip"
                      size="x-small"
                      variant="text"
                      color="error"
                      icon="mdi-delete"
                      class="ml-1"
                      :loading="deletingFilePath === item.path"
                      @click="deleteFromPrinter(item)"
                    />
                  </template>
                </v-tooltip>
              </td>
            </tr>
          </template>
        </v-data-table>
      </v-card>

      <!-- ── Printer file drop confirm ─────────────────────────────────── -->
      <v-dialog v-model="printerDropDialog" max-width="400">
        <v-card rounded="xl">
          <v-card-title class="pa-4 pb-2 text-subtitle-1 font-weight-bold">Upload to Printer</v-card-title>
          <v-card-text class="pb-2">
            <div class="d-flex align-center ga-2">
              <v-chip size="x-small" :color="printerDropFile?.name?.endsWith('.bgcode') ? 'blue' : 'green'" variant="tonal" label>
                {{ printerDropFile?.name?.endsWith('.bgcode') ? 'bgcode' : 'gcode' }}
              </v-chip>
              <span class="text-body-2 font-weight-medium text-truncate">{{ printerDropFile?.name }}</span>
            </div>
          </v-card-text>
          <v-card-actions class="pa-4 pt-0">
            <v-spacer />
            <v-btn @click="printerDropDialog = false">Cancel</v-btn>
            <v-btn prepend-icon="mdi-upload" @click="confirmPrinterDrop(false)">Upload</v-btn>
            <v-btn color="primary" prepend-icon="mdi-printer-3d" @click="confirmPrinterDrop(true)">Print</v-btn>
          </v-card-actions>
        </v-card>
      </v-dialog>

      <!-- ── Firmware flash confirm ────────────────────────────────────── -->
      <v-dialog v-model="flashDialog" max-width="440">
        <v-card rounded="xl">
          <v-card-title class="pa-4 pb-2 d-flex align-center ga-2 text-subtitle-1 font-weight-bold">
            <v-icon color="amber-darken-2">mdi-lightning-bolt</v-icon>
            Flash Firmware
          </v-card-title>
          <v-card-text class="pb-2">
            <div class="d-flex align-center ga-2 mb-3">
              <v-chip size="x-small" color="amber-darken-2" variant="tonal" label>fw</v-chip>
              <span class="text-body-2 font-weight-medium text-truncate">{{ flashTargetFile?.name }}</span>
            </div>
            <v-alert type="warning" variant="tonal" density="compact">
              The printer will flash this firmware and reboot immediately. Any active print will be interrupted.
            </v-alert>
          </v-card-text>
          <v-card-actions class="pa-4 pt-0">
            <v-spacer />
            <v-btn @click="flashDialog = false">Cancel</v-btn>
            <v-btn
              color="amber-darken-2"
              variant="tonal"
              prepend-icon="mdi-lightning-bolt"
              :loading="flashingFilePath != null"
              @click="confirmFlashFirmware"
            >Flash &amp; Reboot</v-btn>
          </v-card-actions>
        </v-card>
      </v-dialog>

      <!-- ── Timelapse Gallery ──────────────────────────────────────────── -->
      <v-card
        v-if="printer.cameraUrl && (timelapseVideos.length > 0 || timelapseVideosLoading)"
        rounded="xl"
        class="mb-4"
      >
        <v-card-title class="pa-4 pb-2 d-flex align-center ga-2 text-subtitle-1 font-weight-bold">
          <v-icon size="20">mdi-video-outline</v-icon>
          Timelapse Videos
          <v-spacer />
          <v-btn
            size="small"
            variant="text"
            :loading="timelapseVideosLoading"
            icon="mdi-refresh"
            @click="loadTimelapseVideos()"
          />
        </v-card-title>
        <v-divider />

        <v-card-text v-if="timelapseVideosLoading && timelapseVideos.length === 0" class="d-flex justify-center py-8">
          <v-progress-circular indeterminate size="32" color="primary" />
        </v-card-text>

        <v-card-text v-else-if="timelapseVideos.length === 0" class="text-center text-medium-emphasis py-8">
          No timelapse videos yet. Enable timelapse and start a print with M9001 in your slicer's after-layer G-code.
        </v-card-text>

        <v-list v-else density="compact" class="py-1">
          <v-list-item
            v-for="video in timelapseVideos"
            :key="video.jobId"
          >
            <template #prepend>
              <v-icon size="20" color="primary" class="mr-2">mdi-film</v-icon>
            </template>
            <v-list-item-title class="text-body-2">{{ video.filename }}</v-list-item-title>
            <v-list-item-subtitle class="text-caption text-medium-emphasis">Job {{ video.jobId }}</v-list-item-subtitle>
            <template #append>
              <v-btn
                size="small"
                variant="text"
                color="primary"
                :href="`${video.url}?token=${cameraToken}`"
                target="_blank"
                prepend-icon="mdi-download"
              >
                Download
              </v-btn>
            </template>
          </v-list-item>
        </v-list>
      </v-card>

      <!-- ── Firmware Settings ────────────────────────────────────────── -->
      <v-card
        v-if="isSpoolSyncPrinter"
        rounded="xl"
        class="mb-4"
      >
        <v-card-title class="pa-4 pb-2 d-flex align-center ga-2 text-subtitle-1 font-weight-bold">
          <v-icon size="20">mdi-cog-outline</v-icon>
          Firmware Settings
          <v-spacer />
          <v-btn
            size="small"
            variant="text"
            :loading="settingsLoading"
            icon="mdi-refresh"
            @click="loadFirmwareSettings"
          />
        </v-card-title>
        <v-divider />
        <v-card-text v-if="settingsLoading && !firmwareSettings" class="d-flex justify-center py-8">
          <v-progress-circular indeterminate size="32" color="primary" />
        </v-card-text>
        <v-card-text v-else-if="firmwareSettings" class="pa-3">
          <!-- SpoolSync mode -->
          <div class="d-flex align-center gap-3 py-1">
            <v-icon size="18" class="flex-shrink-0">mdi-link-variant</v-icon>
            <div class="flex-grow-1 min-width-0">
              <div class="text-body-2">SpoolSync mode</div>
              <div class="text-caption text-medium-emphasis">Printer reports filament changes to SpoolSync</div>
            </div>
            <v-switch
              v-model="settingsForm.spoolsync_enabled"
              color="primary"
              hide-details
              density="compact"
              class="flex-shrink-0"
              :loading="settingsSaving"
              @update:model-value="saveSettings"
            />
          </div>
          <v-divider class="my-1" />
          <!-- Set Ready mode -->
          <div class="d-flex align-center gap-3 py-1">
            <v-icon size="18" class="flex-shrink-0 text-warning">mdi-home-clock-outline</v-icon>
            <div class="flex-grow-1 min-width-0">
              <div class="text-body-2 d-flex align-center flex-wrap gap-1">
                Home screen "Set Ready" mode
                <v-chip v-if="settingsForm.home_screen_set_ready_mode" size="x-small" color="warning" variant="tonal">
                  Blocks remote printing
                </v-chip>
              </div>
              <div class="text-caption text-medium-emphasis">Replaces the Print button with "Set Ready" — disables remote print from SpoolSync</div>
            </div>
            <v-switch
              v-model="settingsForm.home_screen_set_ready_mode"
              color="warning"
              hide-details
              density="compact"
              class="flex-shrink-0"
              :loading="settingsSaving"
              @update:model-value="saveSettings"
            />
          </div>
          <v-divider class="my-1" />
          <!-- Syslog -->
          <div class="d-flex align-center gap-3 py-1">
            <v-icon size="18" class="flex-shrink-0">mdi-router-wireless</v-icon>
            <div class="flex-grow-1 min-width-0">
              <div class="text-body-2">Syslog</div>
              <div class="text-caption text-medium-emphasis">{{ settingsForm.syslog_host || 'Not configured' }}</div>
            </div>
            <v-switch
              v-model="settingsForm.syslog_enabled"
              color="primary"
              hide-details
              density="compact"
              class="flex-shrink-0"
              :loading="settingsSaving"
              @update:model-value="saveSettings"
            />
          </div>
        </v-card-text>
      </v-card>

      <!-- ── Firmware Update (OTA, connect_server printers) ───────────────── -->
      <v-card
        v-if="isConnectServer"
        id="firmware-update-card"
        ref="firmwareCard"
        rounded="xl"
        class="mb-4"
        :class="{ 'firmware-card--flash': firmwareHighlight }"
      >
        <v-card-title class="pa-4 pb-2 d-flex align-center ga-2 text-subtitle-1 font-weight-bold">
          <v-icon size="20">mdi-cloud-download-outline</v-icon>
          Firmware Update
          <v-spacer />
          <v-btn
            size="small"
            variant="text"
            :loading="firmwareLoading"
            icon="mdi-refresh"
            @click="loadFirmwareAvailable"
          />
        </v-card-title>
        <v-divider />
        <v-card-text class="pa-4">
          <div class="d-flex align-center justify-space-between mb-3">
            <div>
              <div class="text-caption text-medium-emphasis">Installed version</div>
              <div class="text-body-1 font-weight-medium">
                {{ printer.connectionDetails?.firmwareVersion ?? printer.connectionDetails?.firmware ?? 'Unknown' }}
              </div>
            </div>
            <v-chip v-if="firmwareAvailable?.model" size="small" variant="tonal" prepend-icon="mdi-printer-3d">
              {{ firmwareAvailable.model }}
            </v-chip>
          </div>

          <!-- Push / flash in progress -->
          <template v-if="firmwareProgress && firmwareProgress.state !== 'error'">
            <div class="text-body-2 mb-1">
              {{ firmwareProgress.state === 'flashing'
                ? 'Flashing — the printer will reboot…'
                : `Pushing ${firmwareProgress.version} (${firmwareProgress.progress || 0}%)` }}
            </div>
            <v-progress-linear
              :model-value="firmwareProgress.progress || 0"
              :indeterminate="firmwareProgress.state === 'flashing'"
              color="primary"
              height="8"
              rounded
            />
          </template>

          <!-- Picker / errors -->
          <template v-else>
            <v-alert
              v-if="firmwareProgress?.state === 'error'"
              type="error"
              variant="tonal"
              density="compact"
              class="mb-3"
              closable
              @click:close="printerStore.clearFirmwareProgress(printer.printerId)"
            >
              {{ firmwareProgress.message || 'Firmware update failed' }}
            </v-alert>

            <v-alert
              v-if="firmwareAvailable && !firmwareAvailable.canUpdate && firmwareAvailable.reason"
              type="info"
              variant="tonal"
              density="compact"
              class="mb-3"
            >
              {{ firmwareAvailable.reason }}
            </v-alert>

            <div
              v-if="!firmwareLoading && (firmwareAvailable?.versions?.length ?? 0) === 0"
              class="text-body-2 text-medium-emphasis"
            >
              No firmware versions have been published for this model yet.
            </div>
            <div v-else class="d-flex align-center ga-2">
              <v-select
                v-model="selectedFirmwareVersion"
                :items="firmwareVersionItems"
                item-title="title"
                item-value="value"
                label="Version"
                density="compact"
                hide-details
                variant="outlined"
                class="flex-grow-1"
                :loading="firmwareLoading"
              />
              <v-btn
                color="primary"
                :disabled="!firmwareAvailable?.canUpdate || !selectedFirmwareVersion || printerBusy || selectedIsCurrent"
                :loading="firmwareUpdating"
                @click="firmwareUpdateDialog = true"
              >
                Update
              </v-btn>
            </div>
            <div v-if="printerBusy" class="text-caption text-warning mt-2 d-flex align-center ga-1">
              <v-icon size="14">mdi-alert</v-icon>
              Printer is busy — updates are disabled while a job is active.
            </div>
            <div v-else-if="selectedIsCurrent && !firmwareLoading" class="text-caption text-medium-emphasis mt-2">
              This is the currently installed version.
            </div>
          </template>
        </v-card-text>
      </v-card>

      <!-- Confirm firmware update -->
      <v-dialog v-model="firmwareUpdateDialog" max-width="440">
        <v-card rounded="xl">
          <v-card-title class="pa-4">Update firmware?</v-card-title>
          <v-card-text class="px-4">
            Push firmware <strong>{{ selectedFirmwareVersion }}</strong> to
            <strong>{{ printer?.name }}</strong> over the network and flash it. The
            printer will reboot when the update completes — make sure it is not printing.
          </v-card-text>
          <v-card-actions class="px-4 pb-4">
            <v-spacer />
            <v-btn variant="text" @click="firmwareUpdateDialog = false">Cancel</v-btn>
            <v-btn color="primary" :loading="firmwareUpdating" @click="doFirmwareUpdate">Update &amp; flash</v-btn>
          </v-card-actions>
        </v-card>
      </v-dialog>

      <!-- ── Print History ───────────────────────────────────────────────── -->
      <v-card rounded="xl">
        <v-card-title class="pa-4 pb-2 text-subtitle-1 font-weight-bold"
          >Print History</v-card-title
        >
        <v-card-text
          v-if="groupedPrintJobs.length === 0"
          class="text-center text-medium-emphasis py-8"
        >
          <v-icon size="40" class="mb-2">mdi-history</v-icon>
          <div>No print jobs recorded yet</div>
        </v-card-text>
        <v-list v-else density="compact" class="py-0">
          <template v-for="(group, idx) in groupedPrintJobs" :key="group.key">
            <v-list-item :subtitle="formatJobDate(group.completedAt)">
              <template #prepend>
                <v-icon size="18" class="mr-2 text-medium-emphasis"
                  >mdi-file-outline</v-icon
                >
              </template>
              <template #title>
                <span class="text-body-2 font-weight-bold">{{
                  group.fileName ?? "Unknown file"
                }}</span>
              </template>
              <template #append>
                <v-chip size="x-small" color="orange" variant="tonal">
                  {{ Math.round(group.totalUsed_g) }}g
                </v-chip>
              </template>
            </v-list-item>
            <v-list-item
              v-for="job in group.jobs"
              :key="job.printJobId"
              class="pl-10"
              density="compact"
            >
              <template #prepend>
                <div
                  class="rounded-circle mr-3 flex-shrink-0"
                  :style="{
                    width: '10px',
                    height: '10px',
                    background: job.spool?.filamentType?.colorHex || '#aaa',
                  }"
                />
              </template>
              <template #title>
                <span class="text-caption">
                  {{ job.spool?.filamentType?.brand }}
                  {{ job.spool?.filamentType?.name ?? "Unknown spool" }}
                </span>
              </template>
              <template #append>
                <v-chip
                  v-if="job.filamentUsed_g != null"
                  size="x-small"
                  color="orange"
                  variant="tonal"
                >
                  {{ Math.round(job.filamentUsed_g) }}g
                </v-chip>
              </template>
            </v-list-item>
            <v-divider v-if="idx < groupedPrintJobs.length - 1" class="my-1" />
          </template>
        </v-list>
      </v-card>
    </template>

    <!-- Loading overlay -->
    <div v-if="loading" class="d-flex justify-center align-center py-16">
      <v-progress-circular indeterminate size="64" color="primary" />
    </div>

    <!-- ── Dialogs (unchanged logic) ──────────────────────────────────── -->

    <!-- Stop confirmation dialog -->
    <v-dialog v-model="stopConfirmDialog" max-width="380">
      <v-card rounded="xl">
        <v-card-title class="text-h6 pt-4 px-4">Stop print?</v-card-title>
        <v-card-text class="text-body-2 text-medium-emphasis px-4 pb-2">
          The current print will be cancelled and cannot be resumed.
        </v-card-text>
        <v-card-actions class="pa-4 pt-2 ga-2">
          <v-spacer />
          <v-btn variant="text" @click="stopConfirmDialog = false">Cancel</v-btn>
          <v-btn color="error" variant="tonal" :loading="jobActionLoading === 'stop'" @click="handleStop">Stop print</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- Tune dialog -->
    <v-dialog v-model="tuneDialog" max-width="480" scrollable>
      <v-card rounded="xl">
        <v-card-title class="d-flex align-center justify-space-between pt-4 px-4">
          <span>Tune</span>
          <v-btn icon="mdi-close" variant="text" size="small" @click="tuneDialog = false" />
        </v-card-title>
        <v-divider />
        <v-card-text class="pa-4">
          <!-- Speed -->
          <div class="text-caption text-medium-emphasis text-uppercase font-weight-bold mb-1">Print Speed</div>
          <div class="d-flex align-center ga-3 mb-4">
            <v-slider
              v-model="tuneForm.speed"
              min="1" max="200" step="1"
              color="primary"
              hide-details
              class="flex-grow-1"
            />
            <v-text-field
              v-model.number="tuneForm.speed"
              type="number" min="1" max="200"
              density="compact" variant="outlined" hide-details
              suffix="%" style="width:90px"
            />
          </div>

          <!-- Per-tool: Flow + Nozzle Temp -->
          <template v-for="t in tuneForm.tools" :key="t.tool">
            <div class="d-flex align-center justify-space-between mb-1">
              <span class="text-caption text-medium-emphasis text-uppercase font-weight-bold">
                {{ tuneForm.tools.length > 1 ? `Tool ${t.tool + 1}` : 'Tool' }}
              </span>
              <span v-if="t.currentNozzle != null" class="text-caption text-medium-emphasis">
                {{ Math.round(t.currentNozzle) }}°C now
              </span>
            </div>
            <!-- Flow -->
            <div class="d-flex align-center ga-2 mb-2">
              <v-icon size="15" color="teal" class="flex-shrink-0">mdi-water-percent</v-icon>
              <span class="text-caption" style="min-width:44px">Flow</span>
              <v-slider v-model="t.flow" min="1" max="200" step="1" color="teal" hide-details class="flex-grow-1" />
              <v-text-field
                v-model.number="t.flow"
                type="number" min="1" max="200"
                density="compact" variant="outlined" hide-details
                suffix="%" style="width:88px"
              />
            </div>
            <!-- Nozzle temp -->
            <div class="d-flex align-center ga-2 mb-4">
              <v-icon size="15" color="orange" class="flex-shrink-0">mdi-thermometer</v-icon>
              <span class="text-caption" style="min-width:44px">Nozzle</span>
              <v-text-field
                v-model.number="t.targetNozzle"
                type="number" min="0" max="320"
                density="compact" variant="outlined" hide-details
                suffix="°C" class="flex-grow-1"
              />
            </div>
          </template>

          <!-- Bed temperature -->
          <div class="text-caption text-medium-emphasis text-uppercase font-weight-bold mb-1">Bed Temperature</div>
          <div class="d-flex align-center ga-2 mb-4">
            <v-icon size="15" color="deep-orange" class="flex-shrink-0">mdi-heat-wave</v-icon>
            <v-text-field
              v-model.number="tuneForm.targetBed"
              type="number" min="0" max="120"
              density="compact" variant="outlined" hide-details
              suffix="°C" class="flex-grow-1"
            />
          </div>

          <!-- Fan -->
          <div class="text-caption text-medium-emphasis text-uppercase font-weight-bold mb-1">Fan Speed</div>
          <div class="d-flex align-center ga-3 mb-4">
            <v-slider
              v-model="tuneFormFanPct"
              min="0" max="100" step="1"
              color="blue"
              hide-details
              class="flex-grow-1"
            />
            <v-text-field
              v-model.number="tuneFormFanPct"
              type="number" min="0" max="100"
              density="compact" variant="outlined" hide-details
              suffix="%" style="width:90px"
            />
          </div>

          <!-- Live Z -->
          <div class="text-caption text-medium-emphasis text-uppercase font-weight-bold mb-1">Live Adjust Z</div>
          <div class="d-flex align-center ga-2">
            <v-btn icon="mdi-minus" size="small" variant="tonal" @click="tuneForm.liveZ = +(tuneForm.liveZ - 0.05).toFixed(3)" />
            <v-text-field
              v-model.number="tuneForm.liveZ"
              type="number" step="0.05"
              density="compact" variant="outlined" hide-details
              suffix="mm" class="flex-grow-1 text-center"
            />
            <v-btn icon="mdi-plus" size="small" variant="tonal" @click="tuneForm.liveZ = +(tuneForm.liveZ + 0.05).toFixed(3)" />
          </div>
        </v-card-text>
        <v-divider />
        <v-card-actions class="pa-3 ga-2">
          <v-btn variant="text" @click="tuneDialog = false">Cancel</v-btn>
          <v-spacer />
          <v-btn color="primary" variant="tonal" :loading="tuneApplying" @click="applyTune">Apply</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- Thumbnail lightbox -->
    <v-dialog v-model="thumbnailDialog" max-width="760" @click:outside="thumbnailDialog = false">
      <v-card rounded="xl" class="pa-0 overflow-hidden">
        <div class="d-flex align-center justify-space-between px-4 py-3">
          <span class="text-body-2 font-weight-medium text-truncate" style="max-width:580px">
            {{ thumbnailDialogItem?.displayName }}
          </span>
          <v-btn icon="mdi-close" variant="text" size="small" @click="thumbnailDialog = false" />
        </div>
        <v-divider />
        <v-img
          v-if="thumbnailDialogItem"
          :src="`/api/v1/printers/${printer.printerId}/files/thumbnail?path=${encodeURIComponent(thumbnailDialogItem.path)}&token=${cameraToken}`"
          max-height="540"
          contain
          class="bg-black"
        >
          <template #error>
            <div class="d-flex align-center justify-center pa-12 text-medium-emphasis">
              <v-icon size="48" class="mr-2">mdi-image-off-outline</v-icon>
              Thumbnail not available
            </div>
          </template>
        </v-img>
      </v-card>
    </v-dialog>

    <!-- Edit printer dialog -->
    <v-dialog v-model="editDialog" max-width="600">
      <PrinterForm
        v-if="printer"
        :printer="printer"
        @saved="onEditSaved"
        @cancel="editDialog = false"
      />
    </v-dialog>

    <!-- Stage spool dialog -->
    <v-dialog v-model="stageDialog" max-width="480">
      <v-card rounded="xl">
        <v-card-title class="pa-4"
          >Stage Spool for {{ stageTarget?.name }}</v-card-title
        >
        <v-card-text>
          <p class="text-caption text-medium-emphasis mb-3">
            <template v-if="stageTarget?.associatedSpoolId">
              The current spool stays tracked. The staged spool will be
              committed when you click "Begin Reload".
            </template>
            <template v-else>
              The spool will be committed when you click "Begin Reload".
            </template>
          </p>
          <SpoolPicker v-model="stageSpoolId" :spools="spoolStore.spools" />
        </v-card-text>
        <v-card-actions class="pa-4 pt-0">
          <v-spacer />
          <v-btn @click="stageDialog = false">Cancel</v-btn>
          <v-btn
            color="success"
            :disabled="!stageSpoolId"
            :loading="staging"
            @click="confirmStage"
            >Stage</v-btn
          >
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- Assign spool dialog -->
    <v-dialog v-model="assignDialog" max-width="480">
      <v-card rounded="xl">
        <v-card-title class="pa-4">
          {{
            assignTarget?.associatedSpool
              ? "Replace Spool in"
              : "Load Spool onto"
          }}
          {{ assignTarget?.name }}
        </v-card-title>
        <v-card-text>
          <SpoolPicker v-model="assignSpoolId" :spools="spoolStore.spools" />
        </v-card-text>
        <v-card-actions class="pa-4 pt-0">
          <v-spacer />
          <v-btn @click="assignDialog = false">Cancel</v-btn>
          <v-btn
            color="primary"
            :disabled="!assignSpoolId"
            :loading="assigning"
            @click="confirmAssign"
            >Load</v-btn
          >
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- Material selector for the firmware "Load filament" action -->
    <v-dialog v-model="loadMaterialDialog" max-width="420">
      <v-card rounded="xl">
        <v-card-title class="pa-4">
          Load filament onto {{ loadMaterialTarget?.name }}
        </v-card-title>
        <v-card-text>
          <p class="text-caption text-medium-emphasis mb-3">
            Pick the filament material being loaded. The printer preloads the slot
            and tracks this material (color stays unknown until you link a spool).
          </p>
          <v-select
            v-model="loadMaterial"
            :items="FILAMENT_MATERIALS"
            label="Material"
            variant="outlined"
            density="compact"
          />
        </v-card-text>
        <v-card-actions class="pa-4 pt-0">
          <v-spacer />
          <v-btn @click="loadMaterialDialog = false">Cancel</v-btn>
          <v-btn color="primary" :disabled="!loadMaterial" @click="confirmFirmwareLoad">Load</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- Printing override confirmation -->
    <v-dialog v-model="printingConfirmDialog" max-width="440" persistent>
      <v-card rounded="xl">
        <v-card-title class="pa-4 d-flex align-center ga-2">
          <v-icon color="warning">mdi-alert</v-icon>
          Printer is Printing
        </v-card-title>
        <v-card-text>
          <strong>{{ printer?.name }}</strong> is currently printing and may be
          actively using filament in this slot. Changing filament mid-print can
          cause a failed print or a jam.<br /><br />
          Are you sure you want to proceed?
        </v-card-text>
        <v-card-actions class="pa-4 pt-0">
          <v-spacer />
          <v-btn @click="printingConfirmDialog = false">Cancel</v-btn>
          <v-btn
            color="warning"
            :loading="printingConfirmLoading"
            @click="confirmPrintingOverride"
            >Override</v-btn
          >
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- Configure holder dialog -->
    <v-dialog v-model="configDialog" max-width="480">
      <v-card v-if="configTarget" rounded="xl">
        <v-card-title class="pa-4"
          >Configure {{ configTarget.name }}</v-card-title
        >
        <v-card-text>
          <v-select
            v-model="configForm.type"
            :items="['ACTIVE', 'PASSIVE']"
            label="Holder Type"
            variant="outlined"
            density="compact"
            class="mb-2"
          />
          <template v-if="configForm.type === 'ACTIVE'">
            <v-select
              v-model="configForm.esp32DeviceId"
              :items="esp32Devices"
              item-title="name"
              item-value="deviceId"
              label="ESP32 Device"
              variant="outlined"
              density="compact"
              clearable
              class="mb-2"
            />
            <v-row dense>
              <v-col cols="6">
                <v-text-field
                  v-model.number="configForm.channel"
                  label="Load Cell Channel"
                  type="number"
                  variant="outlined"
                  density="compact"
                  class="mb-2"
                />
              </v-col>
              <v-col cols="6">
                <v-text-field
                  v-model.number="configForm.nfcReaderChannel"
                  label="NFC Channel"
                  type="number"
                  variant="outlined"
                  density="compact"
                  class="mb-2"
                />
              </v-col>
            </v-row>
            <v-switch
              v-model="configForm.hasLoadCell"
              label="Has Load Cell"
              density="compact"
            />
            <v-switch
              v-model="configForm.hasNfc"
              label="Has NFC Reader"
              density="compact"
            />
          </template>
        </v-card-text>
        <v-card-actions class="pa-4 pt-0">
          <v-spacer />
          <v-btn @click="configDialog = false">Cancel</v-btn>
          <v-btn color="primary" :loading="configuring" @click="confirmConfig"
            >Save</v-btn
          >
        </v-card-actions>
      </v-card>
    </v-dialog>
  </div>
</template>

<script setup>
defineOptions({ name: "PrinterDetailView" });
import { ref, computed, onMounted, onActivated, watchEffect, nextTick } from "vue";
import { useRoute } from "vue-router";
import PrinterStatusChip from "@/components/PrinterStatusChip.vue";
import PrinterForm from "@/components/forms/PrinterForm.vue";
import SpoolPicker from "@/components/SpoolPicker.vue";
import { usePrinterStore } from "@/store/printers";
import { useSpoolStore } from "@/store/spools";
import { useAuthStore } from "@/store/auth";
import { useUiStore } from "@/store/ui";
import apiClient from "@/services/apiClient";

const route = useRoute();
const printerStore = usePrinterStore();
const spoolStore = useSpoolStore();
const authStore = useAuthStore();
const uiStore = useUiStore();
// Printer-native file state
const printerFiles = ref([]);
// Default the file list to newest-first (by the "Modified" column); users can
// still re-sort by clicking column headers.
const printerFilesSortBy = ref([{ key: 'timestamp', order: 'desc' }]);
const printerFilesLoading = ref(false);
const printerFilesError = ref(null);
const printerFilesPending = ref(false); // connect_server: waiting for firmware to respond
const fileActionError = ref(null);
const printingFilePath = ref(null);
const deletingFilePath = ref(null);
const flashingFilePath = ref(null);
const flashDialog = ref(false);
const flashTargetFile = ref(null);
const thumbnailDialog = ref(false);
const thumbnailDialogItem = ref(null);

// Drag-drop upload to printer
const printerFileDragOver = ref(false);
const printerDropDialog = ref(false);
const printerDropFile = ref(null);
let printerDragCounter = 0;

// Job controls
const jobActionLoading = ref(null); // 'pause' | 'resume' | 'stop' | null
const jobActionError = ref(null);
const stopConfirmDialog = ref(false);

// Tune dialog
const tuneDialog = ref(false);
const tuneDialogLoading = ref(false);
const tuneApplying = ref(false);
const tuneForm = ref({
  speed: 100,
  fanSpeed: 0,
  liveZ: 0,
  targetBed: 60,
  tools: [{ tool: 0, flow: 100, targetNozzle: 215, currentNozzle: null }],
});
const tuneFormFanPct = computed({
  get: () => Math.round((tuneForm.value.fanSpeed / 255) * 100),
  set: (pct) => { tuneForm.value.fanSpeed = Math.round((pct / 100) * 255); },
});

// True when printer is paused very early (heat soak scenario) — Resume button shows "Skip Heat Soak"
const isEarlyPause = computed(() =>
  printer.value?.status === 'PAUSED' &&
  (printer.value?.currentJobDetails?.axisZ ?? 1) <= 0.3 &&
  (printer.value?.currentJobDetails?.timePrinting ?? 999) < 120
);

// True when printer is printing but still heat soaking (Z near 0, early, bed not yet at target)
const isHeatSoaking = computed(() => {
  const jd = printer.value?.currentJobDetails;
  if (printer.value?.status !== 'PRINTING' || !jd) return false;
  const axisZ = jd.axisZ ?? 1;
  const timePrinting = jd.timePrinting ?? 999;
  const tempBed = jd.tempBed ?? null;
  const targetBed = jd.targetBed ?? null;
  if (axisZ > 0.3 || timePrinting > 180) return false;
  // Bed is still heating toward target (more than 5°C away) OR we're very early (< 60s)
  if (tempBed !== null && targetBed !== null && targetBed > 30 && tempBed < targetBed - 5) return true;
  return timePrinting < 60;
});

const maxPrinterFileTools = computed(() =>
  printer.value?.spoolHolders?.length ?? 0
);

const printerFileHeaders = computed(() => {
  const cols = [
    { title: '', key: 'thumbnail', sortable: false, width: 72 },
    { title: 'Name', key: 'displayName', sortable: true },
    { title: 'Size', key: 'size', sortable: true, width: 90 },
    { title: 'Modified', key: 'timestamp', sortable: true, width: 120 },
  ];
  for (let t = 1; t <= maxPrinterFileTools.value; t++) {
    cols.push({ title: `T${t}`, key: `tool_${t - 1}`, sortable: false, width: 80 });
  }
  cols.push({ title: '', key: 'actions', sortable: false, align: 'end', width: 100 });
  return cols;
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

const printer = ref(null);

// Prusa Connect proxy health (single-connection mode) — prominent header chip.
// Real MMU (eject) vs single-tool/toolchanger (unload). Prefer the explicit
// runtime flag the firmware reports; fall back to the tool-count heuristic for
// old firmware (which wrongly counts a toolchanger like the XL as MMU — corrected
// once that printer reports the flag).
const isMmu = computed(() => {
  const d = printer.value?.connectionDetails ?? {};
  return typeof d.mmu === "boolean" ? d.mmu : (d.extruderCount ?? 1) > 1;
});

const prusaProxyState = computed(() => printer.value?.prusaProxy?.state || "down");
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
  down: "grey-darken-1",
}[prusaProxyState.value] || "grey-darken-1"));
const prusaProxyLabel = computed(() => ({
  connected: "Prusa proxy: live",
  connecting: "Prusa proxy: connecting",
  error: "Prusa proxy: error",
  down: "Prusa proxy: down",
}[prusaProxyState.value] || "Prusa proxy"));
const prusaProxyTip = computed(() => {
  const s = printer.value?.prusaProxy;
  if (!s) return "";
  return s.lastError ? `${prusaProxyLabel.value} — ${s.lastError}` : prusaProxyLabel.value;
});
const loading = ref(true);
const syncing = ref(false);
const printJobs = ref([]);
const holderCount = ref(0);
const settingCount = ref(false);
const editDialog = ref(false);
const cameraError = ref(false);
const streamLive = ref(false); // true once the live MJPEG stream has rendered a frame
const posterError = ref(false); // true once we've given up fetching a poster
const posterAttempt = ref(0); // cache-buster; bumped to retry a cold poster
const POSTER_MAX_ATTEMPTS = 5;
const cameraToken = computed(() => authStore.token);

// A cold poster returns 404 instantly while the backend captures one in the
// background; retry a few times so it appears without a full page reload.
function onPosterError() {
  if (posterAttempt.value >= POSTER_MAX_ATTEMPTS) {
    posterError.value = true;
    return;
  }
  setTimeout(() => { posterAttempt.value += 1; }, 3000);
}

const assignDialog = ref(false);
const assignTarget = ref(null);
const assignSpoolId = ref(null);
const assigning = ref(false);

const stageDialog = ref(false);
const stageTarget = ref(null);
const stageSpoolId = ref(null);
const staging = ref(false);
const reloading = ref(false);

// Material picker shown by the firmware "Load filament" button.
const loadMaterialDialog = ref(false);
const loadMaterialTarget = ref(null);
const loadMaterial = ref("PLA");
const FILAMENT_MATERIALS = [
  "PLA", "PETG", "ASA", "ABS", "PC", "PVB", "HIPS", "PP",
  "FLEX", "PA", "PLA-CF", "PETG-CF", "PA-CF",
];

const hasStagedSlots = computed(
  () =>
    printer.value?.spoolHolders.some((h) => h.stagedSpoolId || h.stagedEmpty) ??
    false,
);

const sortedHolders = computed(() =>
  [...(printer.value?.spoolHolders ?? [])].sort(
    (a, b) => (a.slotIndex ?? 0) - (b.slotIndex ?? 0),
  ),
);

const activeHolderId = computed(() => {
  if (printer.value?.activeTool == null) return null;
  return (
    printer.value.spoolHolders.find(
      (h) => h.slotIndex === printer.value.activeTool,
    )?.spoolHolderId ?? null
  );
});

const printingConfirmDialog = ref(false);
const printingConfirmLoading = ref(false);
let pendingOverrideAction = null;

const configDialog = ref(false);
const configTarget = ref(null);
const configuring = ref(false);
const configForm = ref({});
const esp32Devices = ref([]);

// Custom firmware (prusalink_buddy) state
const isSpoolSyncPrinter = computed(() =>
  printer.value?.features?.includes("spoolsync_settings"),
);

// Direct load/unload/change buttons — available for both custom buddy firmware and connect_server
const hasDirectFilamentControl = computed(() =>
  isSpoolSyncPrinter.value || printer.value?.connectMode === 'connect_server',
);

// Staging + Begin Reload workflow — buddy filament_reload feature OR connect_server
const hasFilamentReload = computed(() =>
  printer.value?.features?.includes('filament_reload') || printer.value?.connectMode === 'connect_server',
);

// ── Manual control (jog / home / toolchange) ──────────────────────────
// Only for connect_server printers, and only while idle — hidden during a
// print (PRINTING/PAUSED) so the carriage can't be jogged mid-job.
const showManualControl = computed(
  () =>
    printer.value?.connectMode === 'connect_server' &&
    !['PRINTING', 'PAUSED', 'OFFLINE'].includes(printer.value?.status),
);

// Number of tools/extruders reported by the firmware.
const toolCount = computed(() => {
  const d = printer.value?.connectionDetails ?? {};
  return d.extruderCount ?? d.tool_count ?? 1;
});

// (isMmu is defined once above, near the proxy-state computeds.)

// A toolchanger (e.g. XL) has multiple tools but is NOT an MMU — only those get
// tool pick-up / park controls. A real MMU must not.
const isToolchanger = computed(
  () => toolCount.value > 1 && !isMmu.value,
);

const manualLoading = ref(null); // key of the in-flight action, or null
const manualError = ref(null);

async function runManual(key, fn) {
  manualLoading.value = key;
  manualError.value = null;
  try {
    await fn();
  } catch (err) {
    manualError.value =
      err.response?.data?.message || 'Manual control command failed.';
  } finally {
    manualLoading.value = null;
  }
}

function manualMove(axis, distance) {
  return runManual(`move-${axis}-${distance}`, () =>
    printerStore.firmwareMove(printer.value.printerId, { axis, distance }),
  );
}

// Bed dimensions (mm) for the XY pad / Z slider, by printer model. Order matters:
// match the most specific token first. Falls back to a generic 250×210×220 bed.
const BED_SIZES = [
  { m: 'XL', x: 360, y: 360, z: 360 },
  { m: 'COREONE', x: 250, y: 220, z: 270 },
  { m: 'MINI', x: 180, y: 180, z: 180 },
  { m: 'MK3', x: 250, y: 210, z: 210 },
  { m: 'IX', x: 250, y: 210, z: 220 },
  { m: 'MK4', x: 250, y: 210, z: 220 },
];
const bedSize = computed(() => {
  const model = (printer.value?.connectionDetails?.printerModel || '').toUpperCase();
  return BED_SIZES.find((b) => model.includes(b.m)) ?? { x: 250, y: 210, z: 220 };
});
const zHeight = ref(0);
const padTarget = ref(null); // { x, y, left%, top% } of the last clicked point

// Live filament-operation FSM (the printer's load/unload wizard) — reflect its
// state and let the user answer its prompts from here.
const filamentOp = computed(() => {
  const d = printer.value?.currentJobDetails ?? {};
  return {
    active: !!d.filamentOpActive,
    phase: d.filamentOpPhase ?? null,
    dialogId: d.filamentDialogId ?? null,
    buttons: Array.isArray(d.filamentOpButtons) ? d.filamentOpButtons : [],
  };
});
const dialogBusy = ref(null);
const dialogError = ref(null);
function humanizeToken(s) {
  return s
    ? String(s).replace(/[_-]+/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase())
    : '';
}
const filamentOpPhaseLabel = computed(() =>
  filamentOp.value.phase ? humanizeToken(filamentOp.value.phase) : 'Printer needs your input',
);
function dialogBtnLabel(b) {
  return humanizeToken(b);
}
function dialogBtnColor(b) {
  const k = String(b).toUpperCase();
  if (['NO', 'CANCEL', 'STOP', 'ABORT', 'UNLOAD', 'RETRY'].includes(k)) return 'error';
  if (['YES', 'CONTINUE', 'DONE', 'OK', 'NEXT', 'LOAD', 'PURGE', 'PURGE_MORE'].includes(k))
    return 'primary';
  return undefined;
}
async function respondDialog(button) {
  if (!filamentOp.value.dialogId) return;
  dialogBusy.value = button;
  dialogError.value = null;
  try {
    await printerStore.firmwareDialogResponse(printer.value.printerId, {
      dialogId: filamentOp.value.dialogId,
      button,
    });
  } catch (e) {
    dialogError.value = e.response?.data?.message || 'Failed to send response to the printer.';
  } finally {
    dialogBusy.value = null;
  }
}

function manualMoveTo(coords) {
  return runManual('moveto', () =>
    printerStore.firmwareMoveTo(printer.value.printerId, coords),
  );
}
function onPadClick(evt) {
  const rect = evt.currentTarget.getBoundingClientRect();
  const fx = Math.min(1, Math.max(0, (evt.clientX - rect.left) / rect.width));
  const fy = Math.min(1, Math.max(0, (evt.clientY - rect.top) / rect.height));
  const x = Math.round(fx * bedSize.value.x);
  const y = Math.round((1 - fy) * bedSize.value.y); // screen top = bed max Y (front at bottom)
  padTarget.value = { x, y, left: fx * 100, top: fy * 100 };
  return manualMoveTo({ x, y });
}
function onZSlider(val) {
  return manualMoveTo({ z: Math.round(val) });
}
function manualHome() {
  return runManual('home', () =>
    printerStore.firmwareHome(printer.value.printerId),
  );
}
function manualSelectTool(tool) {
  return runManual(`tool-${tool}`, () =>
    printerStore.firmwareSelectTool(printer.value.printerId, tool),
  );
}
function manualPark() {
  return runManual('park', () =>
    printerStore.firmwarePark(printer.value.printerId),
  );
}

// ── Firmware over-the-air update (connect_server printers) ──────────────────
const isConnectServer = computed(() => printer.value?.connectMode === 'connect_server');
const firmwareAvailable = ref(null);
const firmwareLoading = ref(false);
const firmwareUpdating = ref(false);
const selectedFirmwareVersion = ref(null);
const firmwareUpdateDialog = ref(false);
const firmwareHighlight = ref(false);

// The fleet-wide badge status for this printer (populated by PrintersView; may
// be absent on a deep-link, which just means no badge).
const firmwareUpdateBadge = computed(() => {
  const s = printer.value ? printerStore.firmwareUpdates[printer.value.printerId] : null;
  return s?.updateAvailable ? s : null;
});

// Scroll the OTA card into view and flash it, from the header flash icon or a
// ?firmware=1 deep-link off the printers list.
function revealFirmwareUpdater() {
  const el = document.getElementById('firmware-update-card');
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  firmwareHighlight.value = false;
  requestAnimationFrame(() => { firmwareHighlight.value = true; });
  setTimeout(() => { firmwareHighlight.value = false; }, 2000);
}

// Deep-link from the printers list ("update available" badge → ?firmware=1).
async function maybeRevealFirmwareFromQuery() {
  if (!route.query.firmware || !isConnectServer.value) return;
  await nextTick();
  revealFirmwareUpdater();
}

const firmwareProgress = computed(() =>
  printer.value ? printerStore.firmwareProgress[printer.value.printerId] ?? null : null,
);
const printerBusy = computed(() =>
  printer.value?.status === 'PRINTING' || printer.value?.status === 'PAUSED',
);
const firmwareVersionItems = computed(() =>
  (firmwareAvailable.value?.versions ?? []).map((v) => ({
    title: v.isCurrent ? `${v.version} (installed)` : v.version,
    value: v.version,
  })),
);
const selectedIsCurrent = computed(() =>
  !!(firmwareAvailable.value?.versions ?? []).find((v) => v.version === selectedFirmwareVersion.value)?.isCurrent,
);

async function loadFirmwareAvailable() {
  if (!printer.value) return;
  firmwareLoading.value = true;
  try {
    const data = await printerStore.getFirmwareAvailable(printer.value.printerId);
    firmwareAvailable.value = data;
    const list = data?.versions ?? [];
    // Default to the newest version that isn't already installed.
    selectedFirmwareVersion.value = (list.find((v) => !v.isCurrent) ?? list[0])?.version ?? null;
  } catch (err) {
    firmwareAvailable.value = {
      versions: [], canUpdate: false,
      reason: err.response?.data?.message || 'Failed to load firmware versions',
    };
  } finally {
    firmwareLoading.value = false;
  }
}

async function doFirmwareUpdate() {
  if (!printer.value || !selectedFirmwareVersion.value) return;
  firmwareUpdating.value = true;
  try {
    await printerStore.updateFirmware(printer.value.printerId, selectedFirmwareVersion.value);
    // Seed local progress immediately; Socket.IO events take it from here.
    printerStore.handleFirmwareProgress({
      printerId: printer.value.printerId, version: selectedFirmwareVersion.value, progress: 0,
    });
    uiStore.notify({ message: `Pushing firmware ${selectedFirmwareVersion.value} to ${printer.value.name}…`, type: 'info' });
    firmwareUpdateDialog.value = false;
  } catch (err) {
    uiStore.notify({ message: err.response?.data?.message || 'Failed to start firmware update', type: 'error' });
  } finally {
    firmwareUpdating.value = false;
  }
}

const firmwareSettings = ref(null);
const settingsLoading = ref(false);
const settingsSaving = ref(false);
const settingsForm = ref({
  spoolsync_enabled: false,
  syslog_host: "",
  syslog_enabled: false,
  home_screen_set_ready_mode: false,
});

// Timelapse state
const recordingMode = ref('DISABLED');
const timelapseToggling = ref(false);
const timelapseFirmwareError = ref(null);

const recordingModeItems = [
  { title: 'Disabled', value: 'DISABLED' },
  { title: 'Timelapse', value: 'TIMELAPSE' },
  { title: 'Print', value: 'PRINT' },
];
const recordingModeHint = computed(() => ({
  DISABLED: 'No recording during prints',
  TIMELAPSE: 'Frame every 15 s, compiled to a sped-up video',
  PRINT: 'Full real-time video of the print',
}[recordingMode.value] ?? ''));
// Mode explainer text intentionally removed (both PRINT and TIMELAPSE) — the
// mode labels are self-explanatory; the alert is hidden when this is empty.
const recordingModeDetail = computed(() => '');

function modeFromConfig(cfg) {
  return cfg?.mode ?? (cfg?.enabled ? 'TIMELAPSE' : 'DISABLED');
}
const timelapseVideos = ref([]);
const timelapseVideosLoading = ref(false);

const ledZone = ref("all");
const ledEffect = ref("solid");
const ledColorHex = ref("#ffffff");
const ledSending = ref(false);
const ledStopping = ref(false);
const activeEffect = ref(null);

const holderFirmwareLoading = ref({});

const zoneItems = [
  { title: "All", value: "all" },
  { title: "LCD", value: "lcd" },
  { title: "Side Strip", value: "side" },
  { title: "Tool LEDs (Dwarfs)", value: "dwarfs" },
];
const effectItems = [
  { title: "Solid", value: "solid" },
  { title: "Pulse", value: "pulse" },
  { title: "Rainbow", value: "rainbow" },
  { title: "Police", value: "police" },
  { title: "Fire", value: "fire" },
  { title: "Party", value: "party" },
];

watchEffect(() => {
  const live = printerStore.printers.find(
    (p) => p.printerId === route.params.printerId,
  );
  if (live) printer.value = live;
});

// When firmware responds to SEND_FILE_INFO, update the file list reactively
watchEffect(() => {
  const pid = route.params.printerId;
  const files = printerStore.printerFilesMap[pid];
  if (files) {
    printerFiles.value = files;
    printerFilesPending.value = false;
  }
});

let _mountedPrinterId = null;

onMounted(async () => {
  _mountedPrinterId = route.params.printerId;
  const [printerData, jobs, , devicesData] = await Promise.all([
    printerStore.fetchPrinter(route.params.printerId),
    printerStore.fetchPrintJobs(route.params.printerId),
    spoolStore.fetchSpools(),
    apiClient.get("/esp32-devices"),
  ]);
  printer.value = printerData;
  printerStore.handlePrinterCreated(printerData);
  printJobs.value = jobs;
  holderCount.value = printerData.spoolHolders.length;
  esp32Devices.value = devicesData.data;
  loading.value = false;

  if (printerData.features?.includes("spoolsync_settings")) {
    loadFirmwareSettings();
  }
  if (printerData.features?.includes("file_print")) {
    loadPrinterFiles(printerData.printerId);
  }
  if (printerData.connectMode === "connect_server") {
    loadFirmwareAvailable();
  }
  if (printerData.cameraUrl) {
    recordingMode.value = modeFromConfig(printerData.timelapseConfig);
    loadTimelapseVideos(printerData.printerId);
  }
  maybeRevealFirmwareFromQuery();
});

// When navigating back to a cached detail page, refresh printer + jobs data.
// If the user navigated to a different printer, do a full reload instead.
onActivated(async () => {
  if (_mountedPrinterId !== route.params.printerId) {
    // Different printer — do a full reload
    _mountedPrinterId = route.params.printerId;
    loading.value = true;
    cameraError.value = false;
    streamLive.value = false;
    posterError.value = false;
    posterAttempt.value = 0;
    const [printerData, jobs, , devicesData] = await Promise.all([
      printerStore.fetchPrinter(route.params.printerId),
      printerStore.fetchPrintJobs(route.params.printerId),
      spoolStore.fetchSpools(),
      apiClient.get("/esp32-devices"),
    ]);
    printer.value = printerData;
    printerStore.handlePrinterCreated(printerData);
    printJobs.value = jobs;
    holderCount.value = printerData.spoolHolders.length;
    esp32Devices.value = devicesData.data;
    loading.value = false;
    if (printerData.features?.includes("spoolsync_settings")) loadFirmwareSettings();
    if (printerData.features?.includes("file_print")) loadPrinterFiles(printerData.printerId);
    if (printerData.connectMode === "connect_server") loadFirmwareAvailable();
    if (printerData.cameraUrl) {
      recordingMode.value = modeFromConfig(printerData.timelapseConfig);
      loadTimelapseVideos(printerData.printerId);
    }
    maybeRevealFirmwareFromQuery();
  } else if (!loading.value) {
    // Same printer returning from navigation — light refresh (no stream interruption)
    printerStore.fetchPrinter(route.params.printerId).then((p) => {
      printer.value = p;
      holderCount.value = p.spoolHolders.length;
    });
    printerStore.fetchPrintJobs(route.params.printerId).then((j) => {
      printJobs.value = j;
    });
  }
});


const groupedPrintJobs = computed(() => {
  const groups = new Map();
  for (const job of printJobs.value) {
    const roundedStart = job.startedAt
      ? new Date(
          Math.round(new Date(job.startedAt).getTime() / 60000) * 60000,
        ).toISOString()
      : "unknown";
    const key = `${job.fileName ?? ""}::${roundedStart}`;
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        fileName: job.fileName,
        completedAt: job.completedAt,
        jobs: [],
        totalUsed_g: 0,
      });
    }
    const g = groups.get(key);
    g.jobs.push(job);
    g.totalUsed_g += job.filamentUsed_g ?? 0;
    if (job.completedAt > g.completedAt) g.completedAt = job.completedAt;
  }
  return [...groups.values()];
});

function remainingGrams(holder) {
  const spool = holder.associatedSpool;
  if (!spool) return 0;
  const tare = spool.filamentType?.spoolWeight_g ?? 200;
  const current = holder.currentWeight_g ?? spool.currentWeight_g ?? 0;
  return Math.round(Math.max(0, current - tare));
}

// Per-slot filament the PRINTER reports via telemetry (0-indexed by slotIndex).
function printerSlot(holder) {
  const idx = holder.slotIndex ?? -1;
  if (idx < 0) return null;
  return printer.value?.currentJobDetails?.slotFilament?.[idx] ?? null;
}
function printerPresent(holder) {
  return !!printerSlot(holder)?.present;
}
// Effective color/material for a slot: prefer the linked spool, else what the
// printer reports.
function slotColorHex(holder) {
  return holder.associatedSpool?.filamentType?.colorHex || printerSlot(holder)?.color || null;
}
function slotMaterial(holder) {
  return holder.associatedSpool?.filamentType?.material || printerSlot(holder)?.material || null;
}

// True when filament is present (a linked spool, or the printer reports it loaded)
// but we don't have a known color for it. Drives the rainbow "color wheel" strip.
function slotColorUnknown(holder) {
  const hasFilament = !!holder.associatedSpool || printerPresent(holder);
  return hasFilament && !slotColorHex(holder);
}

function weightPct(holder) {
  const spool = holder.associatedSpool;
  if (!spool) return 0;
  const tare = spool.filamentType?.spoolWeight_g ?? 200;
  const net = Math.max(
    0,
    (holder.currentWeight_g ?? spool.currentWeight_g ?? 0) - tare,
  );
  const init = Math.max(0, spool.initialWeight_g - tare);
  return init > 0 ? (net / init) * 100 : 0;
}

function weightColor(holder) {
  const pct = weightPct(holder);
  if (pct > 50) return "success";
  if (pct > 20) return "warning";
  return "error";
}

async function handleSync() {
  syncing.value = true;
  printer.value = await printerStore.syncStatus(route.params.printerId);
  syncing.value = false;
}

async function applyHolderCount() {
  settingCount.value = true;
  printer.value = await printerStore.setSpoolHolderCount(
    route.params.printerId,
    holderCount.value,
  );
  holderCount.value = printer.value.spoolHolders.length;
  settingCount.value = false;
}

async function onEditSaved() {
  editDialog.value = false;
  printer.value = await printerStore.fetchPrinter(route.params.printerId);
}

function openAssignDialog(holder) {
  assignTarget.value = holder;
  assignSpoolId.value = null;
  assignDialog.value = true;
}

async function confirmAssign() {
  if (!assignSpoolId.value) return;
  if (printer.value?.status === "PRINTING") {
    pendingOverrideAction = async () => {
      printer.value = await printerStore.assignSpool(
        assignTarget.value.spoolHolderId,
        assignSpoolId.value,
        true,
      );
      assignDialog.value = false;
    };
    assignDialog.value = false;
    printingConfirmDialog.value = true;
    return;
  }
  assigning.value = true;
  printer.value = await printerStore.assignSpool(
    assignTarget.value.spoolHolderId,
    assignSpoolId.value,
  );
  assignDialog.value = false;
  assigning.value = false;
}

async function handleRemoveSpool(holder) {
  // "Mark as unloaded" = mark the filament removed with NO printer motion
  // (clears the DB slot + sends SET_SLOT_FILAMENT clear). This deliberately does
  // NOT route through the reload-staging flow, which physically ejects (M705) on
  // "Begin Reload". Physical unload is the separate "Eject" button.
  if (printer.value?.status === "PRINTING") {
    pendingOverrideAction = async () => {
      printer.value = await printerStore.removeSpool(
        holder.spoolHolderId,
        true,
      );
    };
    printingConfirmDialog.value = true;
    return;
  }
  printer.value = await printerStore.removeSpool(holder.spoolHolderId);
}

async function confirmPrintingOverride() {
  if (!pendingOverrideAction) return;
  printingConfirmLoading.value = true;
  try {
    await pendingOverrideAction();
  } finally {
    printingConfirmLoading.value = false;
    printingConfirmDialog.value = false;
    pendingOverrideAction = null;
  }
}

function openStageDialog(holder) {
  stageTarget.value = holder;
  stageSpoolId.value = null;
  stageDialog.value = true;
}

async function confirmStage() {
  if (!stageSpoolId.value) return;
  staging.value = true;
  printer.value = await printerStore.stageSpool(
    stageTarget.value.spoolHolderId,
    stageSpoolId.value,
  );
  stageDialog.value = false;
  staging.value = false;
}

async function handleStageEmpty(holder) {
  printer.value = await printerStore.stageSpool(holder.spoolHolderId, null);
}

async function handleClearStaged(holder) {
  printer.value = await printerStore.clearStagedSpool(holder.spoolHolderId);
}

async function handleBeginReload() {
  reloading.value = true;
  printer.value = await printerStore.beginReload(printer.value.printerId);
  reloading.value = false;
}

function openConfigDialog(holder) {
  configTarget.value = holder;
  configForm.value = {
    type: holder.type,
    esp32DeviceId: holder.esp32Device?.deviceId ?? null,
    channel: holder.channel ?? null,
    nfcReaderChannel: holder.nfcReaderChannel ?? null,
    hasLoadCell: holder.hasLoadCell,
    hasNfc: holder.hasNfc,
  };
  configDialog.value = true;
}

async function confirmConfig() {
  configuring.value = true;
  await printerStore.configureHolder(
    configTarget.value.spoolHolderId,
    configForm.value,
  );
  printer.value = await printerStore.fetchPrinter(route.params.printerId);
  configDialog.value = false;
  configuring.value = false;
}

async function loadFirmwareSettings() {
  settingsLoading.value = true;
  try {
    const data = await printerStore.getFirmwareSettings(route.params.printerId);
    firmwareSettings.value = data;
    settingsForm.value = {
      spoolsync_enabled: data.spoolsync_enabled ?? false,
      syslog_host: data.syslog_host ?? "",
      syslog_enabled: data.syslog_enabled ?? false,
      home_screen_set_ready_mode: data.home_screen_set_ready_mode ?? false,
    };
  } catch {
    // silently fail — printer may be offline
  } finally {
    settingsLoading.value = false;
  }
}

// ── Job controls ──────────────────────────────────────────────────────────────

async function handlePause() {
  jobActionLoading.value = 'pause';
  jobActionError.value = null;
  try {
    await printerStore.pauseJob(printer.value.printerId);
  } catch (err) {
    jobActionError.value = err.response?.data?.message || 'Could not pause the print.';
  } finally {
    jobActionLoading.value = null;
  }
}

/** Skips heat soaking: pause the job then immediately resume, which skips the heat-soak wait. */
async function handleSkipHeatSoak() {
  jobActionLoading.value = 'pause';
  jobActionError.value = null;
  try {
    await printerStore.pauseJob(printer.value.printerId);
    // Small delay to let the printer transition to PAUSED before resuming
    await new Promise((r) => setTimeout(r, 1200));
    await printerStore.resumeJob(printer.value.printerId);
  } catch (err) {
    jobActionError.value = err.response?.data?.message || 'Could not skip heat soaking.';
  } finally {
    jobActionLoading.value = null;
  }
}

async function handleResume() {
  jobActionLoading.value = 'resume';
  jobActionError.value = null;
  try {
    await printerStore.resumeJob(printer.value.printerId);
  } catch (err) {
    jobActionError.value = err.response?.data?.message || 'Could not resume the print.';
  } finally {
    jobActionLoading.value = null;
  }
}

async function handleStop() {
  jobActionLoading.value = 'stop';
  jobActionError.value = null;
  try {
    await printerStore.stopJob(printer.value.printerId);
    stopConfirmDialog.value = false;
  } catch (err) {
    jobActionError.value = err.response?.data?.message || 'Could not stop the print.';
    stopConfirmDialog.value = false;
  } finally {
    jobActionLoading.value = null;
  }
}

async function openTuneDialog() {
  tuneDialogLoading.value = true;
  try {
    const extra = await printerStore.getTuneState(printer.value.printerId);
    const jd = printer.value?.currentJobDetails ?? {};
    tuneForm.value = {
      speed:     extra.speed     ?? jd.speed    ?? 100,
      fanSpeed:  extra.fanSpeed  ?? 0,
      liveZ:     extra.liveZ     ?? 0,
      targetBed: extra.targetBed ?? jd.targetBed ?? jd.tempBed ?? 60,
      tools: extra.tools?.length
        ? extra.tools
        : [{ tool: 0, flow: jd.flow ?? 100, targetNozzle: jd.targetNozzle ?? jd.tempNozzle ?? 215, currentNozzle: null }],
    };
  } catch { /* non-fatal — open with defaults */ } finally {
    tuneDialogLoading.value = false;
  }
  tuneDialog.value = true;
}

async function applyTune() {
  tuneApplying.value = true;
  try {
    await printerStore.applyTune(printer.value.printerId, {
      speed:     tuneForm.value.speed,
      fanSpeed:  tuneForm.value.fanSpeed,
      liveZ:     tuneForm.value.liveZ,
      targetBed: tuneForm.value.targetBed,
      tools:     tuneForm.value.tools,
    });
    tuneDialog.value = false;
  } catch (err) {
    jobActionError.value = err.response?.data?.message || 'Tune command failed.';
  } finally {
    tuneApplying.value = false;
  }
}

async function setRecordingMode(mode) {
  const prev = recordingMode.value;
  recordingMode.value = mode; // optimistic
  timelapseToggling.value = true;
  timelapseFirmwareError.value = null;
  try {
    const updated = await printerStore.updateTimelapseConfig(printer.value.printerId, { mode });
    if (updated?.timelapseConfig) printer.value.timelapseConfig = updated.timelapseConfig;
  } catch (err) {
    recordingMode.value = prev; // revert on failure
    const msg = err.response?.data?.message;
    timelapseFirmwareError.value = msg || 'Could not save the recording mode — please try again.';
  } finally {
    timelapseToggling.value = false;
  }
}

async function loadTimelapseVideos(printerId) {
  timelapseVideosLoading.value = true;
  try {
    timelapseVideos.value = await printerStore.fetchTimelapseVideos(printerId ?? printer.value.printerId);
  } catch {
    // silently fail
  } finally {
    timelapseVideosLoading.value = false;
  }
}

async function saveSettings() {
  settingsSaving.value = true;
  try {
    await printerStore.updateFirmwareSettings(route.params.printerId, {
      spoolsync_enabled: settingsForm.value.spoolsync_enabled,
      syslog_host: settingsForm.value.syslog_host || undefined,
      syslog_enabled: settingsForm.value.syslog_enabled,
      home_screen_set_ready_mode: settingsForm.value.home_screen_set_ready_mode,
    });
    firmwareSettings.value = {
      ...firmwareSettings.value,
      ...settingsForm.value,
    };
  } finally {
    settingsSaving.value = false;
  }
}

function hexToRgb(hex) {
  const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  return result
    ? {
        r: parseInt(result[1], 16),
        g: parseInt(result[2], 16),
        b: parseInt(result[3], 16),
      }
    : { r: 255, g: 255, b: 255 };
}

async function applyLedEffect() {
  ledSending.value = true;
  try {
    const color = hexToRgb(ledColorHex.value);
    const result = await printerStore.setLeds(
      printer.value.printerId,
      ledEffect.value,
      color,
      ledZone.value,
    );
    activeEffect.value = result;
  } finally {
    ledSending.value = false;
  }
}

async function stopLedEffect() {
  ledStopping.value = true;
  try {
    await printerStore.stopLeds(printer.value.printerId);
    activeEffect.value = null;
  } finally {
    ledStopping.value = false;
  }
}

function firmwareLoad(holder) {
  // Ask which material is being loaded, then preload (M704) and track it.
  loadMaterialTarget.value = holder;
  loadMaterial.value =
    holder.associatedSpool?.filamentType?.material || "PLA";
  loadMaterialDialog.value = true;
}

async function confirmFirmwareLoad() {
  const holder = loadMaterialTarget.value;
  if (!holder) return;
  const id = holder.spoolHolderId;
  loadMaterialDialog.value = false;
  holderFirmwareLoading.value = {
    ...holderFirmwareLoading.value,
    [id]: "load",
  };
  try {
    await printerStore.firmwareFilamentLoad(
      printer.value.printerId,
      holder.slotIndex ?? 0,
      loadMaterial.value || null,
    );
  } finally {
    const copy = { ...holderFirmwareLoading.value };
    delete copy[id];
    holderFirmwareLoading.value = copy;
  }
}

async function firmwareUnload(holder) {
  const id = holder.spoolHolderId;
  holderFirmwareLoading.value = {
    ...holderFirmwareLoading.value,
    [id]: "unload",
  };
  try {
    await printerStore.firmwareFilamentUnload(
      printer.value.printerId,
      holder.slotIndex ?? 0,
    );
  } finally {
    const copy = { ...holderFirmwareLoading.value };
    delete copy[id];
    holderFirmwareLoading.value = copy;
  }
}

async function firmwareChange(holder) {
  const id = holder.spoolHolderId;
  holderFirmwareLoading.value = {
    ...holderFirmwareLoading.value,
    [id]: "change",
  };
  try {
    await printerStore.firmwareFilamentChange(
      printer.value.printerId,
      holder.slotIndex ?? 0,
      true,
    );
  } finally {
    const copy = { ...holderFirmwareLoading.value };
    delete copy[id];
    holderFirmwareLoading.value = copy;
  }
}

async function loadPrinterFiles(printerId) {
  printerFilesLoading.value = true;
  printerFilesError.value = null;
  printerFilesPending.value = false;
  fileActionError.value = null;
  try {
    const result = await printerStore.listPrinterFiles(printerId ?? printer.value.printerId);
    // connect_server printers return { files, cached, refreshing, message }
    // regular printers return a plain array
    const files = Array.isArray(result) ? result : (result.files ?? []);
    printerFiles.value = files;
    if (!Array.isArray(result) && !result.cached) {
      printerFilesPending.value = true;
    }
    // Silently preload full-size thumbnails into the browser cache so the
    // lightbox opens instantly rather than waiting for the image to fetch.
    const pid = printerId ?? printer.value.printerId;
    const tok = cameraToken.value;
    files
      .filter((f) => f.hasThumbnail)
      .forEach((f) => {
        const img = new Image();
        img.src = `/api/v1/printers/${pid}/files/thumbnail?path=${encodeURIComponent(f.path)}&token=${tok}`;
      });
  } catch (err) {
    const status = err.response?.status;
    const msg = err.response?.data?.message;
    if (status === 503) {
      printerFilesError.value = msg || 'Printer is offline or not reachable.';
    } else if (status === 502) {
      printerFilesError.value = msg || 'Printer returned an error. Check the printer is on and connected.';
    } else {
      printerFilesError.value = msg || 'Could not load files from printer.';
    }
  } finally {
    printerFilesLoading.value = false;
  }
}

function refreshPrinterFiles() {
  loadPrinterFiles();
}

function onPrinterFileDragOver(event) {
  if (!event.dataTransfer?.types?.includes('Files')) return;
  printerDragCounter++;
  printerFileDragOver.value = true;
}

function onPrinterFileDragLeave() {
  printerDragCounter--;
  if (printerDragCounter <= 0) {
    printerDragCounter = 0;
    printerFileDragOver.value = false;
  }
}

function onPrinterFileDrop(event) {
  printerDragCounter = 0;
  printerFileDragOver.value = false;
  const file = event.dataTransfer?.files[0];
  if (!file) return;
  if (!/\.(gcode|bgcode)$/i.test(file.name)) {
    fileActionError.value = 'Only .gcode and .bgcode files are accepted.';
    return;
  }
  printerDropFile.value = file;
  printerDropDialog.value = true;
}

async function confirmPrinterDrop(printAfterUpload) {
  const file = printerDropFile.value;
  printerDropDialog.value = false;
  printerDropFile.value = null;
  if (!file || !printer.value) return;

  const uploadId = `${printer.value.printerId}_drop_${Date.now()}`;
  uiStore.startPrintUpload({
    uploadId,
    fileName: file.name,
    printerName: printer.value.name,
    icon: printAfterUpload ? 'mdi-printer-3d' : 'mdi-upload',
  });

  const formData = new FormData();
  formData.append('file', file);
  formData.append('printAfterUpload', String(printAfterUpload));
  formData.append('uploadId', uploadId);

  try {
    await apiClient.post(
      `/printers/${printer.value.printerId}/printer-files/upload`,
      formData,
      { headers: { 'Content-Type': 'multipart/form-data' } },
    );
    uiStore.completePrintUpload({ uploadId, withStart: printAfterUpload });
    loadPrinterFiles();
  } catch (err) {
    uiStore.failPrintUpload({ uploadId, message: err.response?.data?.message || 'Failed to upload to printer.' });
  }
}

async function startFilePrint(file) {
  fileActionError.value = null;
  printingFilePath.value = file.path;
  try {
    await printerStore.startPrinterFilePrint(printer.value.printerId, file.path);
  } catch (err) {
    fileActionError.value = err.response?.data?.message || err.message || 'Could not start print.';
  } finally {
    printingFilePath.value = null;
  }
}

async function deleteFromPrinter(file) {
  deletingFilePath.value = file.path;
  fileActionError.value = null;
  try {
    await printerStore.deletePrinterFile(printer.value.printerId, file.path);
    printerFiles.value = printerFiles.value.filter((f) => f.path !== file.path);
  } catch (err) {
    fileActionError.value = err.response?.data?.message || err.message || 'Could not delete file.';
  } finally {
    deletingFilePath.value = null;
  }
}

function promptFlashFirmware(file) {
  flashTargetFile.value = file;
  flashDialog.value = true;
}

async function confirmFlashFirmware() {
  if (!flashTargetFile.value) return;
  flashingFilePath.value = flashTargetFile.value.path;
  flashDialog.value = false;
  fileActionError.value = null;
  try {
    await printerStore.flashFirmwareFile(printer.value.printerId, flashTargetFile.value.name);
  } catch (err) {
    fileActionError.value = err.response?.data?.message || err.message || 'Could not queue firmware flash.';
  } finally {
    flashingFilePath.value = null;
    flashTargetFile.value = null;
  }
}

function formatFileSize(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

function formatDate(iso) {
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function formatTime(seconds) {
  if (!seconds) return "";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function formatJobDate(iso) {
  return new Date(iso).toLocaleString();
}
</script>

<style scoped>
/* ── Current job panel ───────────────────────────────────────────────── */
.job-thumb {
  width: 100px;
  min-height: 130px;
}
.job-stat {
  display: flex;
  align-items: center;
}

/* ── Hero camera ─────────────────────────────────────────────────────── */
.hero-camera {
  position: relative;
  aspect-ratio: 16 / 9;
  border-radius: 16px;
  overflow: hidden;
  background: rgba(var(--v-theme-surface-variant), 0.5);
}

.hero-camera--printing {
  background: rgba(var(--v-theme-primary), 0.08);
}
.hero-camera--error {
  background: rgba(var(--v-theme-error), 0.08);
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
  opacity: 0.2;
}

.print-progress-bar {
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
}

/* ── Holder grid ─────────────────────────────────────────────────────── */
.holder-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 12px;
}

.holder-card {
  border-radius: 12px;
  border: 1.5px solid rgba(var(--v-border-color), 0.2);
  background: rgba(var(--v-theme-surface-variant), 0.3);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  transition:
    border-color 0.15s,
    box-shadow 0.15s;
}

.holder-card--active {
  border-color: rgba(var(--v-theme-primary), 0.5);
  box-shadow: 0 0 0 1px rgba(var(--v-theme-primary), 0.15);
}

.holder-card--empty {
  opacity: 0.65;
  border-style: dashed;
}

.holder-color-strip {
  height: 6px;
  flex-shrink: 0;
}

/* Rainbow "color wheel" — filament present but its color is unknown. */
.holder-color-strip--unknown {
  background: conic-gradient(
    from 0deg,
    #ff0000, #ff8000, #ffff00, #00ff00, #00ffff, #0000ff, #ff00ff, #ff0000
  );
}

.holder-body {
  padding: 12px;
  display: flex;
  flex-direction: column;
  flex: 1;
}

/* ── Firmware action buttons ─────────────────────────────────────────── */
.firmware-actions {
  border-top: 1px solid rgba(var(--v-border-color), 0.15);
}

/* Flash the OTA card when reached via the flash icon / ?firmware=1 deep-link. */
.firmware-card--flash {
  animation: firmware-card-flash 2s ease-out;
}

@keyframes firmware-card-flash {
  0% { box-shadow: 0 0 0 0 rgba(var(--v-theme-info), 0.6); }
  30% { box-shadow: 0 0 0 4px rgba(var(--v-theme-info), 0.35); }
  100% { box-shadow: 0 0 0 0 rgba(var(--v-theme-info), 0); }
}

@media (prefers-reduced-motion: reduce) {
  .firmware-card--flash { animation: none; }
}

/* ── LED color input ─────────────────────────────────────────────────── */
.led-color-input {
  width: 40px;
  height: 36px;
  border-radius: 4px;
  border: 1px solid rgba(var(--v-border-color), 0.4);
  cursor: pointer;
  padding: 2px;
  flex-shrink: 0;
  background: none;
}

/* ── Printer file drag-drop ──────────────────────────────────────────── */
.printer-files-card {
  position: relative;
  transition: border-color 0.15s;
}

.printer-files-card--dragover {
  outline: 2px dashed rgba(var(--v-theme-primary), 0.7);
  outline-offset: -2px;
}

.printer-drop-overlay {
  position: absolute;
  inset: 0;
  z-index: 10;
  border-radius: inherit;
  background: rgba(var(--v-theme-surface), 0.92);
  backdrop-filter: blur(4px);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  pointer-events: none;
}

/* Manual-control XY bed pad */
.ss-xy-pad {
  position: relative;
  width: 100%;
  max-width: 220px;
  border: 1px solid rgba(var(--v-border-color), 0.5);
  border-radius: 6px;
  background:
    linear-gradient(rgba(var(--v-border-color), 0.18) 1px, transparent 1px) 0 0 / 100% 25%,
    linear-gradient(90deg, rgba(var(--v-border-color), 0.18) 1px, transparent 1px) 0 0 / 25% 100%,
    rgba(var(--v-theme-surface-light, 128 128 128), 0.04);
  cursor: crosshair;
  overflow: hidden;
}
.ss-xy-pad--busy {
  cursor: progress;
  opacity: 0.6;
}
.ss-xy-pad__hint {
  position: absolute;
  bottom: 4px;
  right: 6px;
  font-size: 0.65rem;
  opacity: 0.5;
  pointer-events: none;
  user-select: none;
}
.ss-xy-pad__dot {
  position: absolute;
  width: 10px;
  height: 10px;
  margin: -5px 0 0 -5px;
  border-radius: 50%;
  background: rgb(var(--v-theme-primary));
  box-shadow: 0 0 0 2px rgba(var(--v-theme-primary), 0.3);
  pointer-events: none;
}
</style>
