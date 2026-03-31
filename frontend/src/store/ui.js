import { defineStore } from 'pinia';
import { ref } from 'vue';

export const useUiStore = defineStore('ui', () => {
  const theme = ref(localStorage.getItem('theme') || 'dark');
  const navDrawerOpen = ref(true);
  const notifications = ref([]);
  const updateAvailable = ref(false);
  // Global spool-edit dialog — opened from NFC scan or default-scale trigger
  const editingSpoolId = ref(null);
  // Global spool-detail dialog — opened anywhere a spool link would navigate
  const spoolDetailId = ref(null);

  // Active printer upload (null when idle)
  // { uploadId, fileName, printerName, icon, progress, status: 'uploading'|'done'|'error', message }
  const printUpload = ref(null);

  function startPrintUpload({ uploadId, fileName, printerName, icon }) {
    printUpload.value = { uploadId, fileName, printerName, icon, progress: 0, status: 'uploading', message: 'Uploading to printer…' };
  }

  function updatePrintUploadProgress({ uploadId, progress }) {
    if (printUpload.value?.uploadId === uploadId) {
      printUpload.value.progress = progress;
    }
  }

  function completePrintUpload({ uploadId, withStart }) {
    if (printUpload.value?.uploadId === uploadId) {
      printUpload.value.status = 'done';
      printUpload.value.progress = 100;
      printUpload.value.message = withStart ? 'Sent! Printer will start shortly.' : 'File uploaded to printer.';
      setTimeout(() => { if (printUpload.value?.uploadId === uploadId) printUpload.value = null; }, 4000);
    }
  }

  function failPrintUpload({ uploadId, message }) {
    if (printUpload.value?.uploadId === uploadId) {
      printUpload.value.status = 'error';
      printUpload.value.message = message;
      setTimeout(() => { if (printUpload.value?.uploadId === uploadId) printUpload.value = null; }, 6000);
    }
  }

  function toggleTheme() {
    theme.value = theme.value === 'dark' ? 'light' : 'dark';
    localStorage.setItem('theme', theme.value);
  }

  function toggleNavDrawer() {
    navDrawerOpen.value = !navDrawerOpen.value;
  }

  function notify({ message, type = 'info', timeout = 4000, action = null }) {
    const id = Date.now();
    notifications.value.push({ id, message, type, timeout, action });
    setTimeout(() => dismissNotification(id), timeout);
  }

  function dismissNotification(id) {
    notifications.value = notifications.value.filter((n) => n.id !== id);
  }

  function markUpdateAvailable() {
    updateAvailable.value = true;
  }

  function openSpoolEdit(spoolId) {
    editingSpoolId.value = spoolId;
  }

  function closeSpoolEdit() {
    editingSpoolId.value = null;
  }

  function openSpoolDetail(spoolId) {
    spoolDetailId.value = spoolId;
  }

  function closeSpoolDetail() {
    spoolDetailId.value = null;
  }

  return { theme, navDrawerOpen, notifications, updateAvailable, editingSpoolId, spoolDetailId, printUpload, toggleTheme, toggleNavDrawer, notify, dismissNotification, markUpdateAvailable, openSpoolEdit, closeSpoolEdit, openSpoolDetail, closeSpoolDetail, startPrintUpload, updatePrintUploadProgress, completePrintUpload, failPrintUpload };
});
