import { defineStore } from 'pinia';
import { ref } from 'vue';
import apiClient from '@/services/apiClient';

export const usePrinterStore = defineStore('printers', () => {
  const printers = ref([]);
  const loading = ref(false);
  const error = ref(null);
  const integrationTypes = ref([]);
  // Per-printer file lists, keyed by printerId
  const printerFilesMap = ref({});
  // Per-printer firmware-update progress, keyed by printerId:
  //   { version, model, state: 'pushing'|'flashing'|'error', progress, sent, total, message }
  const firmwareProgress = ref({});
  // Per-printer firmware update availability, keyed by printerId:
  //   { model, currentVersion, latestVersion, updateAvailable, canUpdate }
  const firmwareUpdates = ref({});

  async function fetchPrinters() {
    loading.value = true;
    error.value = null;
    try {
      const { data } = await apiClient.get('/printers');
      printers.value = data;
    } catch (err) {
      error.value = err.response?.data?.message || 'Failed to load printers';
    } finally {
      loading.value = false;
    }
  }

  async function fetchPrinter(printerId) {
    const { data } = await apiClient.get(`/printers/${printerId}`);
    return data;
  }

  async function createPrinter(payload) {
    const { data } = await apiClient.post('/printers', payload);
    handlePrinterCreated(data);
    return data;
  }

  async function updatePrinter(printerId, payload) {
    const { data } = await apiClient.put(`/printers/${printerId}`, payload);
    const idx = printers.value.findIndex((p) => p.printerId === printerId);
    if (idx !== -1) printers.value[idx] = data;
    return data;
  }

  async function deletePrinter(printerId) {
    await apiClient.delete(`/printers/${printerId}`);
    handlePrinterDeleted({ printerId });
  }

  async function syncStatus(printerId) {
    const { data } = await apiClient.post(`/printers/${printerId}/sync-status`);
    handleStatusUpdate(data);
    return data;
  }

  async function setSpoolHolderCount(printerId, count) {
    const { data } = await apiClient.put(`/printers/${printerId}/spool-holder-count`, { count });
    handlePrinterUpdated(data);
    return data;
  }

  async function configureHolder(spoolHolderId, payload) {
    const { data } = await apiClient.put(`/printers/holders/${spoolHolderId}/configure`, payload);
    return data;
  }

  async function assignSpool(spoolHolderId, spoolId, force = false) {
    const { data } = await apiClient.put(`/printers/holders/${spoolHolderId}/assign-spool`, { spoolId, force });
    handlePrinterUpdated(data);
    return data;
  }

  async function removeSpool(spoolHolderId, force = false) {
    const { data } = await apiClient.delete(`/printers/holders/${spoolHolderId}/assign-spool`, { params: { force: force ? '1' : undefined } });
    handlePrinterUpdated(data);
    return data;
  }

  async function fetchPrintJobs(printerId) {
    const { data } = await apiClient.get(`/printers/${printerId}/print-jobs`);
    return data;
  }

  async function reloadFilaments(printerId, assignments) {
    const { data } = await apiClient.post(`/printers/${printerId}/reload-filaments`, { assignments });
    handlePrinterUpdated(data);
    return data;
  }

  async function stageSpool(spoolHolderId, spoolId) {
    const { data } = await apiClient.put(`/printers/holders/${spoolHolderId}/stage-spool`, { spoolId });
    handlePrinterUpdated(data);
    return data;
  }

  async function clearStagedSpool(spoolHolderId) {
    const { data } = await apiClient.delete(`/printers/holders/${spoolHolderId}/stage-spool`);
    handlePrinterUpdated(data);
    return data;
  }

  async function beginReload(printerId) {
    const { data } = await apiClient.post(`/printers/${printerId}/begin-reload`);
    handlePrinterUpdated(data);
    return data;
  }

  async function setLeds(printerId, effect, color, zone = 'all') {
    const { data } = await apiClient.put(`/printers/${printerId}/leds`, { effect, color, zone });
    return data;
  }

  async function stopLeds(printerId) {
    const { data } = await apiClient.delete(`/printers/${printerId}/leds`);
    return data;
  }

  async function listPrinterFiles(printerId) {
    const { data } = await apiClient.get(`/printers/${printerId}/printer-files`);
    return data;
  }

  async function startPrinterFilePrint(printerId, filename) {
    const { data } = await apiClient.post(`/printers/${printerId}/printer-files/print`, { filename });
    return data;
  }

  async function deletePrinterFile(printerId, filePath) {
    const { data } = await apiClient.delete(`/printers/${printerId}/printer-files`, { params: { path: filePath } });
    return data;
  }

  async function flashFirmwareFile(printerId, filename) {
    const { data } = await apiClient.post(`/printers/${printerId}/printer-files/flash`, { filename });
    return data;
  }

  async function getFirmwareSettings(printerId) {
    const { data } = await apiClient.get(`/printers/${printerId}/settings`);
    return data;
  }

  // Fleet-wide update status for the badge on the printers list. Non-fatal:
  // the CDN being unreachable must not blank out the list.
  async function fetchFirmwareUpdates() {
    try {
      const { data } = await apiClient.get('/printers/firmware/updates');
      firmwareUpdates.value = data;
    } catch {
      firmwareUpdates.value = {};
    }
  }

  async function getFirmwareAvailable(printerId) {
    const { data } = await apiClient.get(`/printers/${printerId}/firmware/available`);
    return data;
  }

  async function updateFirmware(printerId, version) {
    const { data } = await apiClient.post(`/printers/${printerId}/firmware/update`, { version });
    return data;
  }

  async function updateFirmwareSettings(printerId, settings) {
    const { data } = await apiClient.put(`/printers/${printerId}/settings`, settings);
    return data;
  }

  async function firmwareFilamentLoad(printerId, tool, material = null) {
    const { data } = await apiClient.post(`/printers/${printerId}/filament/load`, { tool, material });
    return data;
  }

  async function firmwareFilamentUnload(printerId, tool) {
    const { data } = await apiClient.post(`/printers/${printerId}/filament/unload`, { tool });
    return data;
  }

  async function firmwareFilamentChange(printerId, tool, replace = false) {
    const { data } = await apiClient.post(`/printers/${printerId}/filament/change`, { tool, replace });
    return data;
  }

  async function firmwareMove(printerId, { axis, distance }) {
    const { data } = await apiClient.post(`/printers/${printerId}/move`, { axis, distance });
    return data;
  }

  async function firmwareMoveTo(printerId, coords) {
    const { data } = await apiClient.post(`/printers/${printerId}/move-to`, coords);
    return data;
  }

  async function firmwareDialogResponse(printerId, { dialogId, button }) {
    const { data } = await apiClient.post(`/printers/${printerId}/filament/dialog-response`, {
      dialog_id: dialogId,
      button,
    });
    return data;
  }

  async function firmwareHome(printerId, axes = null) {
    const { data } = await apiClient.post(`/printers/${printerId}/home`, { axes });
    return data;
  }

  async function firmwareSelectTool(printerId, tool) {
    const { data } = await apiClient.post(`/printers/${printerId}/tool`, { tool, action: 'select' });
    return data;
  }

  async function firmwarePark(printerId) {
    const { data } = await apiClient.post(`/printers/${printerId}/tool`, { action: 'park' });
    return data;
  }

  async function updateTimelapseConfig(printerId, config) {
    const { data } = await apiClient.put(`/printers/${printerId}/timelapse-config`, config);
    handlePrinterUpdated(data);
    return data;
  }

  async function fetchTimelapseVideos(printerId) {
    const { data } = await apiClient.get(`/printers/${printerId}/timelapse`);
    return data;
  }

  async function fetchAllTimelapses(printerId = null) {
    const params = printerId ? { printerId } : {};
    const { data } = await apiClient.get('/printers/timelapse', { params });
    return data;
  }

  async function deleteTimelapse(printerId, jobId) {
    await apiClient.delete(`/printers/${printerId}/timelapse/${jobId}`);
  }

  async function pauseJob(printerId) {
    const { data } = await apiClient.post(`/printers/${printerId}/job/pause`);
    return data;
  }
  async function resumeJob(printerId) {
    const { data } = await apiClient.post(`/printers/${printerId}/job/resume`);
    return data;
  }
  async function stopJob(printerId) {
    const { data } = await apiClient.delete(`/printers/${printerId}/job`);
    return data;
  }
  async function getTuneState(printerId) {
    const { data } = await apiClient.get(`/printers/${printerId}/tune`);
    return data;
  }
  async function applyTune(printerId, params) {
    const { data } = await apiClient.put(`/printers/${printerId}/tune`, params);
    return data;
  }

  async function fetchIntegrationTypes() {
    const { data } = await apiClient.get('/integrations/types');
    integrationTypes.value = data;
    return data;
  }

  function getIntegrationType(typeId) {
    return integrationTypes.value.find((t) => t.id === typeId) ?? null;
  }

  function handleStatusUpdate(update) {
    // update can be { printerId, status } (WS event) or a full printer object
    const id = update.printerId;
    const idx = printers.value.findIndex((p) => p.printerId === id);
    if (idx !== -1) printers.value[idx] = { ...printers.value[idx], ...update };
  }

  function handleJobUpdate({ printerId, jobDetails }) {
    const idx = printers.value.findIndex((p) => p.printerId === printerId);
    if (idx !== -1) printers.value[idx] = { ...printers.value[idx], currentJobDetails: jobDetails };
  }

  function handlePrinterCreated(printer) {
    if (!printers.value.find((p) => p.printerId === printer.printerId)) {
      printers.value.push(printer);
    }
  }

  function handlePrinterUpdated(printer) {
    const idx = printers.value.findIndex((p) => p.printerId === printer.printerId);
    if (idx !== -1) {
      printers.value[idx] = { ...printers.value[idx], ...printer };
    }
  }

  function handlePrinterDeleted({ printerId }) {
    printers.value = printers.value.filter((p) => p.printerId !== printerId);
  }

  function handlePrinterFilesUpdated({ printerId, files }) {
    if (!printerId || !Array.isArray(files)) return;
    printerFilesMap.value[printerId] = files;
  }

  function handleFirmwareProgress({ printerId, version, model, progress, sent, total }) {
    if (!printerId) return;
    firmwareProgress.value[printerId] = { version, model, state: 'pushing', progress, sent, total };
  }

  function handleFirmwareFlashing({ printerId, version, model }) {
    if (!printerId) return;
    firmwareProgress.value[printerId] = { version, model, state: 'flashing', progress: 100 };
  }

  function handleFirmwareError({ printerId, version, model, message }) {
    if (!printerId) return;
    firmwareProgress.value[printerId] = { version, model, state: 'error', message };
  }

  function clearFirmwareProgress(printerId) {
    delete firmwareProgress.value[printerId];
  }

  return { printers, loading, error, integrationTypes, printerFilesMap, firmwareProgress, firmwareUpdates, fetchFirmwareUpdates, fetchPrinters, fetchPrinter, createPrinter, updatePrinter, deletePrinter, syncStatus, setSpoolHolderCount, configureHolder, assignSpool, removeSpool, fetchPrintJobs, reloadFilaments, stageSpool, clearStagedSpool, beginReload, setLeds, stopLeds, listPrinterFiles, startPrinterFilePrint, deletePrinterFile, flashFirmwareFile, getFirmwareSettings, updateFirmwareSettings, getFirmwareAvailable, updateFirmware, firmwareFilamentLoad, firmwareFilamentUnload, firmwareFilamentChange, firmwareMove, firmwareMoveTo, firmwareHome, firmwareSelectTool, firmwarePark, firmwareDialogResponse, updateTimelapseConfig, fetchTimelapseVideos, fetchAllTimelapses, deleteTimelapse, pauseJob, resumeJob, stopJob, getTuneState, applyTune, fetchIntegrationTypes, getIntegrationType, handleStatusUpdate, handleJobUpdate, handlePrinterCreated, handlePrinterUpdated, handlePrinterDeleted, handlePrinterFilesUpdated, handleFirmwareProgress, handleFirmwareFlashing, handleFirmwareError, clearFirmwareProgress };
});
