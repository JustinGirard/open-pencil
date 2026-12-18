<script setup lang="ts">
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuPortal,
  ContextMenuRoot,
  ContextMenuTrigger
} from 'reka-ui'
import { tv } from 'tailwind-variants'
import { computed, ref, watch } from 'vue'

import {
  FragmintGraphListError,
  listFragmintGraphs,
  type FragmintGraphNode
} from '@/app/plugins/fragmint/graphs/listGraphs'
import IconButton from '@/components/ui/button/IconButton.vue'
import { useMenuUI } from '@/components/ui/menu/menu'
import MenuScrollArea from '@/components/ui/menu/MenuScrollArea.vue'
import pageListTheme from '@/theme/page-list'

interface GraphTreeNode {
  key: string
  label: string
  graphId: string | null
  childrenByLabel: Map<string, GraphTreeNode>
}

interface GraphRow {
  key: string
  label: string
  depth: number
  graphId: string | null
  hasChildren: boolean
  expanded: boolean
}

const props = defineProps<{
  title: string
  testIdPrefix: string
  isActive: boolean
  showGraphs: boolean
  selectedGraphId: string | null
  refreshToken: number | null
  readSelectedGraphId: () => string
  toggleSection: () => void
  selectGraph: (graph: FragmintGraphNode, reason: 'refresh' | 'user') => Promise<void>
  createGraph?: () => void
  refreshGraphs?: () => void
  copyGraph?: (graph: FragmintGraphNode) => void
  renameGraph?: (graphId: string) => void
  deleteGraph?: (graphId: string) => void
}>()

const pageListStyles = tv(pageListTheme)
const listStyles = pageListStyles()
const rowMenu = useMenuUI({ content: 'w-44', item: 'justify-start gap-2' })
const rowMenuDangerItem = useMenuUI({ item: 'justify-start gap-2 text-error' }).item

const loading = ref(true)
const inFlight = ref(false)
const error = ref<string | null>(null)
const graphs = ref<FragmintGraphNode[]>([])
const expandedKeys = ref(new Set<string>())

let settledDirtyAtMs = -1
let queuedDirtyAtMs = -1
let didInitExpansion = false

const tree = computed<GraphTreeNode[]>(() => buildTree(graphs.value))
const rows = computed<GraphRow[]>(() => flattenTree(tree.value, expandedKeys.value))

function findGraphById(graphId: string): FragmintGraphNode | null {
  const gid = (graphId ?? '').trim()
  if (!gid) return null
  for (let i = 0; i < graphs.value.length; i++) {
    const row = graphs.value[i]
    if ((row.graph_id ?? '').trim() !== gid) continue
    return row
  }
  return null
}

function createNode(pathKey: string, label: string): GraphTreeNode {
  return {
    key: pathKey,
    label,
    graphId: null,
    childrenByLabel: new Map<string, GraphTreeNode>()
  }
}

function buildTree(items: FragmintGraphNode[]): GraphTreeNode[] {
  const rootChildren = new Map<string, GraphTreeNode>()

  for (let i = 0; i < items.length; i++) {
    const graph = items[i]
    const segments = graph.graph_name
      .split('/')
      .map((segment) => segment.trim())
      .filter(Boolean)
    if (segments.length === 0) {
      continue
    }

    let path = ''
    let children = rootChildren
    for (let i = 0; i < segments.length; i++) {
      const label = segments[i]
      path = path ? `${path}/${label}` : label

      let node = children.get(label)
      if (!node) {
        node = createNode(path, label)
        children.set(label, node)
      }
      if (i === segments.length - 1) node.graphId = graph.graph_id
      children = node.childrenByLabel
    }
  }

  const sortNodeMap = (map: Map<string, GraphTreeNode>): GraphTreeNode[] =>
    Array.from(map.values()).sort((a, b) => a.label.localeCompare(b.label))

  const normalizeOrder = (nodes: GraphTreeNode[]): GraphTreeNode[] => {
    for (const node of nodes) {
      const sortedChildren = normalizeOrder(sortNodeMap(node.childrenByLabel))
      node.childrenByLabel = new Map(sortedChildren.map((child) => [child.label, child]))
    }
    return nodes
  }

  return normalizeOrder(sortNodeMap(rootChildren))
}

function flattenTree(nodes: GraphTreeNode[], expanded: Set<string>): GraphRow[] {
  const out: GraphRow[] = []
  const visit = (items: GraphTreeNode[], depth: number): void => {
    for (const node of items) {
      const children = Array.from(node.childrenByLabel.values())
      const hasChildren = children.length > 0
      const isExpanded = hasChildren && expanded.has(node.key)
      out.push({
        key: node.key,
        label: node.label,
        depth,
        graphId: node.graphId,
        hasChildren,
        expanded: isExpanded
      })
      if (isExpanded) visit(children, depth + 1)
    }
  }
  visit(nodes, 0)

  return out
}

function collectExpandableKeys(nodes: GraphTreeNode[]): Set<string> {
  const keys = new Set<string>()
  const visit = (items: GraphTreeNode[]): void => {
    for (const node of items) {
      if (node.childrenByLabel.size > 0) keys.add(node.key)
      if (node.childrenByLabel.size > 0) visit(Array.from(node.childrenByLabel.values()))
    }
  }
  visit(nodes)
  return keys
}

function updateExpandedKeys(nodes: GraphTreeNode[]): void {
  const validKeys = collectExpandableKeys(nodes)
  if (!didInitExpansion) {
    expandedKeys.value = validKeys
    didInitExpansion = true
    return
  }

  const next = new Set<string>()
  for (const key of expandedKeys.value) {
    if (validKeys.has(key)) next.add(key)
  }
  expandedKeys.value = next
}

function toggleExpanded(key: string): void {
  const next = new Set(expandedKeys.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  expandedKeys.value = next
}

function graphRowClass(row: GraphRow): string {
  const active = !!row.graphId && row.graphId === props.selectedGraphId
  const base = pageListStyles({ active }).item()
  if (!row.graphId) return `${base} cursor-default text-muted hover:bg-transparent hover:text-muted`
  return base
}

function formatGraphListError(err: unknown): string {
  if (err instanceof FragmintGraphListError) {
    return `${err.message}\n\n${JSON.stringify(err.diagnostics, null, 2)}`
  }
  if (err instanceof Error) return err.stack || err.message
  return String(err)
}

async function requestGraphRefresh(targetDirtyAtMs: number, force = false): Promise<void> {
  if (!force && targetDirtyAtMs <= settledDirtyAtMs) return

  if (inFlight.value) {
    if (targetDirtyAtMs > queuedDirtyAtMs) queuedDirtyAtMs = targetDirtyAtMs
    return
  }

  inFlight.value = true
  if (loading.value && graphs.value.length === 0) error.value = null

  try {
    const nextGraphs = await listFragmintGraphs()
    if (props.refreshToken === null) return
    graphs.value = nextGraphs
    updateExpandedKeys(buildTree(nextGraphs))
    const existing = findGraphById(props.readSelectedGraphId())
    const initial = existing ?? nextGraphs.find(graph => graph.graph_name === 'Default')
    if (!initial) throw new Error('graph_selection_missing_default')
    await props.selectGraph(initial, 'refresh')
    error.value = null
  } catch (err) {
    error.value = formatGraphListError(err)
  } finally {
    inFlight.value = false
    loading.value = false
    if (targetDirtyAtMs > settledDirtyAtMs) settledDirtyAtMs = targetDirtyAtMs

    if (queuedDirtyAtMs > settledDirtyAtMs) {
      const queued = queuedDirtyAtMs
      queuedDirtyAtMs = -1
      void requestGraphRefresh(queued)
    }
  }
}

async function onSelectGraph(graphId: string): Promise<void> {
  if (!graphId) return
  const selected = findGraphById(graphId)
  if (!selected) throw new Error('graph_selection_missing_graph_id')
  await props.selectGraph(selected, 'user')
}

function onCopyGraph(graphId: string): void {
  const graph = findGraphById(graphId)
  if (!graph) throw new Error('graph_copy_missing_graph_id')
  props.copyGraph?.(graph)
}

watch(
  () => props.refreshToken,
  (token, previousToken) => {
    if (token === null) return
    void requestGraphRefresh(token, previousToken == null)
  },
  { immediate: true }
)
</script>

<template>
  <section class="shrink-0 border-b border-border">
    <div class="flex items-center gap-2 px-3 py-1.5">
      <button
        :data-test-id="`${testIdPrefix}-header`"
        class="min-w-0 flex-1 text-left text-[11px] font-semibold text-surface hover:text-foreground"
        :aria-pressed="isActive"
        @click="toggleSection"
      >
        {{ title }}
      </button>
      <IconButton
        v-if="createGraph"
        label="Create new graph"
        size="xs"
        :data-test-id="`${testIdPrefix}-create`"
        @click.stop="createGraph"
      >
        <icon-lucide-plus class="size-3.5" />
      </IconButton>
      <IconButton
        v-if="refreshGraphs"
        label="Refresh graph list"
        size="xs"
        :data-test-id="`${testIdPrefix}-refresh`"
        @click.stop="refreshGraphs"
      >
        <icon-lucide-refresh-cw class="size-3.5" />
      </IconButton>
    </div>

    <div v-if="showGraphs" class="min-h-0">
      <div
        v-if="error"
        :data-test-id="`${testIdPrefix}-error`"
        class="mb-2 rounded border border-red-500/40 bg-red-500/10 p-2 text-[11px] text-red-200 whitespace-pre-wrap select-text"
      >
        {{ error }}
      </div>

      <div
        v-if="loading && graphs.length === 0"
        :data-test-id="`${testIdPrefix}-loading`"
        class="px-3 py-1 text-[11px] text-surface/70"
      >
        Loading graphs...
      </div>

      <div
        v-else-if="!error && graphs.length === 0"
        :data-test-id="`${testIdPrefix}-empty`"
        class="px-3 py-1 text-[11px] text-surface/70"
      >
        No graphs found.
      </div>

      <div v-else-if="graphs.length > 0" :data-test-id="`${testIdPrefix}-tree`">
        <div :class="listStyles.viewport()">
          <div v-for="row in rows" :key="row.key" class="flex items-center">
            <button
              type="button"
              class="mr-1 inline-flex size-4 shrink-0 items-center justify-center rounded text-muted hover:bg-hover hover:text-surface disabled:opacity-40"
              :style="{ marginLeft: `${row.depth * 14}px` }"
              :disabled="!row.hasChildren"
              @click.stop="row.hasChildren ? toggleExpanded(row.key) : undefined"
            >
              <icon-lucide-chevron-down v-if="row.hasChildren && row.expanded" class="size-3" />
              <icon-lucide-chevron-right v-else-if="row.hasChildren" class="size-3" />
            </button>
            <ContextMenuRoot v-if="row.graphId && (copyGraph || renameGraph || deleteGraph)">
              <ContextMenuTrigger as-child>
                <button
                  :class="graphRowClass(row)"
                  :data-test-id="`${testIdPrefix}-graph-row`"
                  :data-graph-id="row.graphId"
                  :aria-pressed="selectedGraphId === row.graphId"
                  @click="onSelectGraph(row.graphId)"
                >
                  <icon-lucide-folder v-if="row.hasChildren" class="size-3 shrink-0 opacity-70" />
                  <icon-lucide-file v-else class="size-3 shrink-0 opacity-70" />
                  <span :class="listStyles.label()">{{ row.label }}</span>
                </button>
              </ContextMenuTrigger>
              <ContextMenuPortal>
                <ContextMenuContent :class="rowMenu.content" :data-test-id="`${testIdPrefix}-row-menu`">
                  <MenuScrollArea>
                    <ContextMenuItem
                      v-if="copyGraph"
                      :class="rowMenu.item"
                      :data-test-id="`${testIdPrefix}-row-copy`"
                      @select="onCopyGraph(row.graphId)"
                    >
                      <icon-lucide-copy :class="rowMenu.icon" />
                      Copy
                    </ContextMenuItem>
                    <ContextMenuItem
                      v-if="renameGraph"
                      :class="rowMenu.item"
                      :data-test-id="`${testIdPrefix}-row-rename`"
                      @select="renameGraph(row.graphId)"
                    >
                      <icon-lucide-pencil :class="rowMenu.icon" />
                      Rename
                    </ContextMenuItem>
                    <ContextMenuItem
                      v-if="deleteGraph"
                      :class="rowMenuDangerItem"
                      :data-test-id="`${testIdPrefix}-row-delete`"
                      @select="deleteGraph(row.graphId)"
                    >
                      <icon-lucide-trash-2 :class="rowMenu.icon" />
                      Delete
                    </ContextMenuItem>
                  </MenuScrollArea>
                </ContextMenuContent>
              </ContextMenuPortal>
            </ContextMenuRoot>
            <button
              v-else
              :class="graphRowClass(row)"
              :data-test-id="row.graphId ? `${testIdPrefix}-graph-row` : undefined"
              :data-graph-id="row.graphId"
              :aria-pressed="row.graphId ? selectedGraphId === row.graphId : undefined"
              :disabled="!row.graphId"
              @click="row.graphId ? onSelectGraph(row.graphId) : undefined"
            >
              <icon-lucide-folder v-if="row.hasChildren" class="size-3 shrink-0 opacity-70" />
              <icon-lucide-file v-else class="size-3 shrink-0 opacity-70" />
              <span :class="listStyles.label()">{{ row.label }}</span>
            </button>
          </div>
        </div>
      </div>
      <slot name="inactive" />
    </div>
  </section>
</template>
