<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { ApplicationState } from '@/app/plugins/application-state/ApplicationState'
import { DispatchUnityCommand } from '@/app/plugins/application-state/DispatchUnityCommand'
import { BaseData } from '@/app/plugins/base/BaseData'
import { FragmintViewport } from '@/app/plugins/fragmint/FragmintViewport'
import type { FragmintGraphNode } from '@/app/plugins/fragmint/graphs/listGraphs'
import { FragmintNodeListError, listFragmintNodesForGraph } from '@/app/plugins/fragmint/graphs/listNodes'
import { resolveFragmintBridgeConfig } from '@/app/plugins/fragmint/unity/bridgeConfig'
import { toast } from '@/app/shell/ui'
import GraphNavigation from '@/components/GraphNavigation.vue'

class GraphSelectionSpec extends BaseData.define({
  graph_id: 'string',
  graph_name: 'string',
  graph_storage_root: 'string',
  selected_server: 'string'
}) {
  override do_every_validation(key: string, value: unknown): [unknown, string] {
    if (typeof value === 'string' && value.trim().length === 0)
      return [value, `graph_selection_missing_${key}`]
    return [value, '']
  }
}

const emit = defineEmits<{ select: [] }>()
const route = useRoute()
const router = useRouter()
const isActive = computed(() => route.query.center_plugin === 'fragmint')

const graphState = ApplicationState.Instance('graph_file_state')
const styleState = ApplicationState.Instance('style_settings')

const FRAGMINT_GRAPH_CREATE_URL = 'fragmint/graph_create'
const FRAGMINT_GRAPH_COPY_URL = 'fragmint/graph_copy'
const FRAGMINT_GRAPH_RENAME_URL = 'fragmint/graph_rename'
const FRAGMINT_GRAPH_DELETE_NUKE_URL = 'fragmint/graph_delete_nuke'

function digestGraphId(value: string): string {
  const raw = (value ?? '').trim()
  if (!raw) return 'empty'
  return `${raw.slice(0, 8)}…(len=${raw.length})`
}

function dispatchGraphCommand(url: string, payload: Record<string, unknown>, successMessage: string): void {
  let immediateFailureHandled = false
  try {
    DispatchUnityCommand({
      url,
      payload,
      meta: { sender: 'open-pencil', source: 'fragmint-left-graphs' },
      timeoutMs: 15000,
      onImmediateFailure: (error) => {
        immediateFailureHandled = true
        const message = error instanceof Error ? error.message : String(error)
        console.error(`[FragmintLeftSection] dispatch failed (${url})`, error)
        toast.error(`Fragmint command dispatch failed (${url}): ${message}`)
      },
      onSuccess: () => toast.info(successMessage),
      onFailure: (response) => toast.error(`Fragmint command failed (${url}): ${JSON.stringify(response)}`)
    })
  } catch (error) {
    if (immediateFailureHandled) return
    console.error(`[FragmintLeftSection] dispatch threw (${url})`, error)
    toast.error(`Fragmint command dispatch failed (${url}): ${error instanceof Error ? error.message : String(error)}`)
  }
}

const selectedGraphId = ref('')
const refreshToken = ref<number | null>(null)

let pollTimer: ReturnType<typeof setInterval> | null = null
let lastObservedDirtyAtMs = 0
let selectNodeListRequestSeq = 0

function toggleGraphs(): void {
  const query = { ...route.query }
  if (query.center_plugin === 'fragmint') delete query.center_plugin
  else query.center_plugin = 'fragmint'
  void router.replace({ path: route.path, query, hash: route.hash })
}

function ensureGraphsOpen(): void {
  if (route.query.center_plugin === 'fragmint') return
  const query = { ...route.query, center_plugin: 'fragmint' }
  void router.replace({ path: route.path, query, hash: route.hash })
}

function readSelectedGraphId(): string {
  return graphState['selected_graph_id'] as string
}

function buildSelectedGraphSavePath(selection: GraphSelectionSpec): string {
  const gid = selection.graph_id.trim()
  const gname = selection.graph_name.trim()
  const graphStorageRoot = selection.graph_storage_root.trim()
  const selectedServer = selection.selected_server.trim()
  return `${graphStorageRoot}/.server_server_local/${selectedServer}/${gid}/${gname}_save.json`
}

async function synchronizeGraphSelection(graph: FragmintGraphNode): Promise<{
  graph: FragmintGraphNode
  selection: GraphSelectionSpec
  changed: boolean
}> {
  const cfg = await resolveFragmintBridgeConfig()
  const graphStorageRoot = cfg.sectionApplicationEnv.graph_storage_root
  if (typeof graphStorageRoot !== 'string' || !graphStorageRoot.trim())
    throw new Error('graph_selection_missing_graph_storage_root')
  const selection = new GraphSelectionSpec({
    graph_id: graph.graph_id,
    graph_name: graph.graph_name,
    graph_storage_root: graphStorageRoot.trim(),
    selected_server: cfg.remoteName
  })
  const path = buildSelectedGraphSavePath(selection)
  const changed =
    readSelectedGraphId() !== selection.graph_id ||
    graphState['selected_graph_path'] !== path

  if (changed) FragmintViewport.current = null
  styleState.update({ graph_storage_root: selection.graph_storage_root })
  graphState.update({
    selected_graph_id: selection.graph_id,
    selected_graph_path: path
  })
  selectedGraphId.value = selection.graph_id
  return { graph, selection, changed }
}

function nextSelectNodeListRequestId(): number {
  selectNodeListRequestSeq += 1
  return selectNodeListRequestSeq
}

function readDirtyAtMs(): number {
  return graphState['graph_list_dirty_at_ms'] as number
}

function writeDirtyAtMs(value: number): void {
  graphState['graph_list_dirty_at_ms'] = value
}

function nextDirtyAtMs(current: number): number {
  const now = Date.now()
  return now > current ? now : current + 1
}

function publishDirtyMarker(): void {
  writeDirtyAtMs(nextDirtyAtMs(readDirtyAtMs()))
}

function onManualRefresh(): void {
  publishDirtyMarker()
}

function onCreateGraph(): void {
  dispatchGraphCommand(FRAGMINT_GRAPH_CREATE_URL, {}, 'Graph create workflow launched.')
}

function onCopyGraph(graph: FragmintGraphNode): void {
  const graphId = graph.graph_id
  dispatchGraphCommand(FRAGMINT_GRAPH_COPY_URL, { graph_id: graphId }, `Copy workflow launched for ${digestGraphId(graphId)}.`)
}

function onRenameGraph(graphId: string): void {
  dispatchGraphCommand(FRAGMINT_GRAPH_RENAME_URL, { graph_id: graphId }, `Rename workflow launched for ${digestGraphId(graphId)}.`)
}

function onDeleteGraphNuke(graphId: string): void {
  dispatchGraphCommand(FRAGMINT_GRAPH_DELETE_NUKE_URL, { graph_id: graphId }, `Delete workflow launched for ${digestGraphId(graphId)}.`)
}

async function onSelectGraph(graph: FragmintGraphNode): Promise<void> {
  const graphId = graph.graph_id
  if (!graphId) return
  ensureGraphsOpen()

  const { graph: selectedGraph, selection, changed } = await synchronizeGraphSelection(graph)
  if (!changed) {
    emit('select')
    return
  }

  const nodeListRequestId = nextSelectNodeListRequestId()
  const rootPath = selectedGraph?.root_path
  if (typeof rootPath !== 'string' || rootPath.trim().length === 0) {
    console.error('[Fragmint list_nodes] failed', {
      graphId,
      rootPath,
      error: new Error('graph_selection_missing_root_path')
    })
    return
  }

  const normalizedRootPath = rootPath.trim()
  const executionGraphPath = `executions/${selection.graph_name}.json`
  try {
    const nodeIds = await listFragmintNodesForGraph({ rootPath: normalizedRootPath, executionGraphPath })
    if (nodeListRequestId !== selectNodeListRequestSeq || readSelectedGraphId() !== graphId) return

    emit('select')

    console.info('[Fragmint list_nodes] success', {
      graphId,
      rootPath: normalizedRootPath,
      nodeIds
    })
  } catch (error) {
    if (nodeListRequestId !== selectNodeListRequestSeq || readSelectedGraphId() !== graphId) return

    const message = error instanceof Error ? error.message : String(error)
    const diagnostics = error instanceof FragmintNodeListError ? error.diagnostics : null
    const httpStatus =
      diagnostics && typeof diagnostics.http_status === 'number'
        ? diagnostics.http_status
        : null

    console.error('[Fragmint list_nodes] failure', {
      graphId,
      rootPath: normalizedRootPath,
      executionGraphPath,
      httpStatus,
      status: httpStatus,
      message,
      diagnostics,
      error
    })
  }
}

async function selectGraph(
  graph: FragmintGraphNode,
  reason: 'refresh' | 'user'
): Promise<void> {
  if (reason === 'refresh') {
    await synchronizeGraphSelection(graph)
    return
  }

  await onSelectGraph(graph)
}

function pollSharedGraphState(): void {
  const sharedSelected = readSelectedGraphId()
  if (sharedSelected !== selectedGraphId.value) selectedGraphId.value = sharedSelected

  const sharedDirtyAtMs = readDirtyAtMs()
  if (sharedDirtyAtMs !== lastObservedDirtyAtMs) {
    lastObservedDirtyAtMs = sharedDirtyAtMs
    refreshToken.value = sharedDirtyAtMs
  }
}

onMounted(() => {
  selectedGraphId.value = readSelectedGraphId()
  lastObservedDirtyAtMs = readDirtyAtMs()
  refreshToken.value = lastObservedDirtyAtMs
  pollTimer = setInterval(pollSharedGraphState, 1000)
})

onUnmounted(() => {
  if (pollTimer) clearInterval(pollTimer)
  pollTimer = null
})
</script>

<template>
  <GraphNavigation
    title="Graphs"
    test-id-prefix="graphs"
    :is-active="isActive"
    :show-graphs="true"
    :selected-graph-id="selectedGraphId"
    :refresh-token="refreshToken"
    :read-selected-graph-id="readSelectedGraphId"
    :toggle-section="toggleGraphs"
    :select-graph="selectGraph"
    :create-graph="onCreateGraph"
    :refresh-graphs="onManualRefresh"
    :copy-graph="onCopyGraph"
    :rename-graph="onRenameGraph"
    :delete-graph="onDeleteGraphNuke"
  >
    <template #inactive>
      <div v-if="!isActive" class="mt-2 text-[10px] text-surface/65">
        Click Graphs to open Fragmint in center view.
      </div>
    </template>
  </GraphNavigation>
</template>
