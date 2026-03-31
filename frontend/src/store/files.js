import { defineStore } from 'pinia';
import { ref } from 'vue';
import apiClient from '@/services/apiClient';

export const useFileStore = defineStore('files', () => {
  const files = ref([]);
  const loading = ref(false);

  async function fetchFiles() {
    loading.value = true;
    try {
      const { data } = await apiClient.get('/files');
      files.value = data;
    } finally {
      loading.value = false;
    }
  }

  async function uploadFile(file, onProgress) {
    const formData = new FormData();
    formData.append('file', file);
    const { data } = await apiClient.post('/files', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
      onUploadProgress: onProgress,
    });
    files.value.unshift(data);
    return data;
  }

  async function deleteFile(fileId) {
    await apiClient.delete(`/files/${fileId}`);
    files.value = files.value.filter((f) => f.fileId !== fileId);
  }

  async function printFile(fileId, printerId, { printAfterUpload = true, uploadId = null } = {}) {
    const { data } = await apiClient.post(`/files/${fileId}/print`, { printerId, printAfterUpload, uploadId });
    return data;
  }

  return { files, loading, fetchFiles, uploadFile, deleteFile, printFile };
});
