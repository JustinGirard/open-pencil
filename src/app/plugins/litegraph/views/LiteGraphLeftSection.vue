<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { FragmintGraphNode } from '@/app/plugins/fragmint/graphs/listGraphs'
import { copyFragmintGraph } from '@/app/plugins/fragmint/storage/connector'
import AppButton from '@/components/ui/button/AppButton.vue'
import { AppDialogBody, AppDialogFooter, AppDialogHeader, AppDialogRoot } from '@/components/ui/dialog'
import AppInput from '@/components/ui/input/AppInput.vue'
import GraphNavigation from '@/components/GraphNavigation.vue'

const props = defineProps<{
  selectedGraphId: string | null
  onSelectGraph: (graph: FragmintGraphNode) => void
}>()

const route = useRoute()
const router = useRouter()
const isActive = computed(() => route.query.center_plugin === 'litegraph')
const refreshToken = ref<number | null>(null)
let activationSequence = 0
const copySource = ref<FragmintGraphNode | null>(null)
const copyName = ref('')
const copyError = ref('')
const copying = ref(false)

watch(
  isActive,
  active => {
    refreshToken.value = active ? ++activationSequence : null
  },
  { immediate: true }
)

function toggleLiteGraph(): void {
  const query = { ...route.query }
  if (isActive.value) delete query.center_plugin
  else query.center_plugin = 'litegraph'
  void router.replace({ path: route.path, query, hash: route.hash })
}

async function selectGraph(
  graph: FragmintGraphNode,
  _reason: 'refresh' | 'user'
): Promise<void> {
  props.onSelectGraph(graph)
}

function beginCopy(graph: FragmintGraphNode): void {
  copySource.value = graph
  copyName.value = `${graph.graph_name} Copy`
  copyError.value = ''
}

function updateCopyOpen(open: boolean): void {
  if (!open && !copying.value) copySource.value = null
}

async function submitCopy(): Promise<void> {
  const source = copySource.value
  const name = copyName.value.trim()
  if (!source || !name || copying.value) return
  copying.value = true
  copyError.value = ''
  try {
    await copyFragmintGraph(source, name)
    copySource.value = null
    refreshToken.value = ++activationSequence
  } catch (error) {
    copyError.value = error instanceof Error ? error.message : String(error)
  } finally {
    copying.value = false
  }
}
</script>

<template>
  <GraphNavigation
    title="LiteGraph"
    test-id-prefix="litegraph"
    :is-active="isActive"
    :show-graphs="isActive"
    :selected-graph-id="selectedGraphId"
    :refresh-token="refreshToken"
    :read-selected-graph-id="() => selectedGraphId ?? ''"
    :toggle-section="toggleLiteGraph"
    :select-graph="selectGraph"
    :copy-graph="beginCopy"
  />
  <AppDialogRoot
    :open="copySource !== null"
    size="sm"
    data-test-id="litegraph-copy-dialog"
    @update:open="updateCopyOpen"
  >
    <AppDialogHeader heading="Copy graph" :description="`Copy ${copySource?.graph_name}`" />
    <AppDialogBody>
      <label class="flex flex-col gap-2 text-xs text-muted">
        Destination graph name
        <AppInput
          v-model="copyName"
          size="md"
          aria-label="Destination graph name"
          @enter="submitCopy"
        />
      </label>
      <p v-if="copyError" role="alert" class="mt-2 text-xs text-error">{{ copyError }}</p>
    </AppDialogBody>
    <AppDialogFooter>
      <AppButton size="md" variant="outline" :disabled="copying" @click="updateCopyOpen(false)">
        Cancel
      </AppButton>
      <AppButton
        size="md"
        color="primary"
        variant="solid"
        data-test-id="litegraph-copy-submit"
        :disabled="copying || !copyName.trim()"
        @click="submitCopy"
      >
        Copy
      </AppButton>
    </AppDialogFooter>
  </AppDialogRoot>
</template>
