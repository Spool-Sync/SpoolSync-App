<template>
  <div />
</template>

<script setup>
import { onMounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useUiStore } from '@/store/ui';

const route = useRoute();
const router = useRouter();
const uiStore = useUiStore();

onMounted(() => {
  uiStore.openSpoolDetail(route.params.spoolId);
  router.replace({ name: 'Spools' });
});
</script>
