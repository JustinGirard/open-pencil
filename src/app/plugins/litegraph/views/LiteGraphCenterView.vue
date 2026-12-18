<script setup lang="ts">
import { LGraph, LGraphCanvas, LiteGraph } from '@comfyorg/litegraph'
import '@comfyorg/litegraph/style.css'
import { onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import { isEditedToggle, markEditedToggle, nodeCatalog, registerNodeCatalog } from '@/app/plugins/litegraph/nodeCatalog'
import { addCanonicalNode, canonicalPortFromName, canonicalPortName } from '@/app/plugins/litegraph/connection/canonicalIdentity'
import { attachTouchSupport } from '@/app/plugins/litegraph/connection/touchSupport'
import { createCanvasId } from '@/app/storage/id'
import AppButton from '@/components/ui/button/AppButton.vue'
import type {
  GraphConnection,
  GraphDocument,
  GraphSummary
} from '@/app/plugins/litegraph/connection/GraphConnection'

const props = defineProps<{
  connection: GraphConnection
  selectedGraph: GraphSummary | null
}>()

const containerRef = useTemplateRef<HTMLDivElement>('container')
const canvasRef = useTemplateRef<HTMLCanvasElement>('canvas')
const loadedGraphId = ref<string | null>(null)
const loadError = ref<string | null>(null)
const saveError = ref<string | null>(null)
const saving = ref(false)
const running = ref(false)
let loadedDocument: GraphDocument | undefined

let graph: LGraph | undefined
let graphCanvas: LGraphCanvas | undefined
let resizeObserver: ResizeObserver | undefined
let detachTouchSupport: (() => void) | undefined
let stopSelectionWatch: (() => void) | undefined
let loadGeneration = 0
let mounted = false

// Issue #306: native editing is local. Only explicit whole-document Save/Load crosses
// the persistence boundary; never synchronize individual edits with the server.

async function loadSelectedGraph(selected: GraphSummary): Promise<void> {
  const generation = ++loadGeneration
  loadedGraphId.value = null
  loadedDocument = undefined
  loadError.value = null
  try {
    const document: GraphDocument = await props.connection.loadGraph(selected)
    if (!mounted || generation !== loadGeneration) return
    const nodeEntries = Object.entries(document).filter(([id]) => id !== '__outputs')
    if (!graph) throw new Error('Native LiteGraph instance is not mounted')
    // Validate and construct before replacing the displayed graph.
    const references: Array<{
      targetId: string, targetMethod: string, targetField: string,
      sourceId: string, sourceMethod: string, sourceField: string
    }> = []
    const restored = nodeEntries.map(([id, raw]) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error(`Invalid canonical node: ${id}`)
      }
      const entry = raw as Record<string, unknown>
      const definition = nodeCatalog.find(item => item.className === entry.clas)
      const dependencies = entry.dependencies as Record<string, unknown> | undefined
      const method = definition?.inputs?.[0]?.method
      const values = method ? dependencies?.[method] : undefined
      const settings = entry.settings as Record<string, unknown> | undefined
      const metadata = entry.meta_data as Record<string, unknown> | undefined
      const position = metadata?.visual_graph_location as Record<string, unknown> | undefined
      if (position && ('w' in position || 'h' in position) &&
          (typeof position.w !== 'number' || typeof position.h !== 'number')) {
        throw new Error(`Invalid canonical node size: ${id}`)
      }
      if (!definition?.fields?.length || !method ||
          !values || typeof values !== 'object' || Array.isArray(values) ||
          settings?.cache_path !== id ||
          typeof entry.name !== 'string' || !entry.name ||
          typeof position?.x !== 'number' || typeof position.y !== 'number') {
        throw new Error(`Unsupported canonical node: ${id}`)
      }
      const properties = values as Record<string, unknown>
      const allowedFields = definition.fields.map(field => field.name)
      if (Object.keys(dependencies ?? {}).some(key => key !== method) ||
          Object.keys(properties).some(key => !allowedFields.includes(key))) {
        throw new Error(`Unsupported canonical dependency content: ${id}`)
      }
      for (const field of definition.fields) {
        const value = properties[field.name]
        if (Array.isArray(value) && value[0] === '__ref') {
          const input = definition.inputs?.find(port =>
            port.method === method && port.field === field.name
          )
          if (!input || value.length !== 4 ||
              typeof value[1] !== 'string' || !value[1] ||
              typeof value[2] !== 'string' || !value[2] ||
              typeof value[3] !== 'string' || !value[3]) {
            throw new Error(`Invalid canonical reference ${field.name}: ${id}`)
          }
          references.push({
            targetId: id, targetMethod: method, targetField: field.name,
            sourceId: value[1], sourceMethod: value[2], sourceField: value[3]
          })
          continue
        }
       if (field.type === 'boolean'
          ? typeof value !== 'boolean'
          : typeof value !== 'string') {
          throw new Error(`Invalid canonical field ${field.name}: ${id}`)
        }
      }
      const node = LiteGraph.createNode(
        `${definition.category}/${definition.className}`, entry.name
      )
      if (!node) throw new Error(`Native type unavailable: ${definition.className}`)
      const nativeProperties = { ...properties }
      for (const reference of references.filter(item => item.targetId === id)) {
        nativeProperties[reference.targetField] = node.properties[reference.targetField]
      }
      const literals = metadata?.connected_field_literals
      if (literals !== undefined) {
        if (!literals || typeof literals !== 'object' || Array.isArray(literals) ||
            Object.keys(literals).some(key => key !== method)) {
          throw new Error(`Invalid connected field literals: ${id}`)
        }
        const methodLiterals = (literals as Record<string, unknown>)[method]
        if (!methodLiterals || typeof methodLiterals !== 'object' ||
            Array.isArray(methodLiterals)) {
          throw new Error(`Invalid connected field literals: ${id}`)
        }
        for (const [field, value] of Object.entries(methodLiterals)) {
          if (!definition.fields.some(item => item.name === field &&
              (item.widget === 'text' && typeof value === 'string' && !!value ||
               item.widget === 'toggle' && typeof value === 'boolean')) ||
              !references.some(item =>
                item.targetId === id && item.targetMethod === method &&
                item.targetField === field
              )) {
            throw new Error(`Invalid connected field literal ${field}: ${id}`)
          }
          nativeProperties[field] = value
        }
      }
      node.configure({
        ...node.serialize(),
        title: entry.name,
        pos: [position.x, position.y],
        ...(typeof position.w === 'number' && typeof position.h === 'number'
          ? { size: [position.w, position.h] } : {}),
        properties: nativeProperties,
        widgets_values: [
          ...definition.fields.filter(field => field.widget === 'toggle')
            .map(field => nativeProperties[field.name]),
          ...definition.fields.filter(field => field.widget === 'text')
            .map(field => Array.isArray(nativeProperties[field.name])
              ? '' : nativeProperties[field.name])
        ]
      })
      if (literals !== undefined) {
        for (const field of Object.keys((literals as Record<string, Record<string, unknown>>)[method])) {
          if (definition.fields.some(item => item.name === field && item.widget === 'toggle')) {
            markEditedToggle(node, field)
          }
        }
      }
      return { id, node, entry, definition }
    })
    graph.clear()
    for (const { id, node } of restored) addCanonicalNode(graph, node, id)
    for (const reference of references) {
      const source = graph.getNodeById(reference.sourceId)
      const target = graph.getNodeById(reference.targetId)
      const outputSlot = source?.outputs.findIndex(port =>
        port.name === canonicalPortName(reference.sourceMethod, reference.sourceField)
      ) ?? -1
      const inputSlot = target?.inputs.findIndex(port =>
        port.name === canonicalPortName(reference.targetMethod, reference.targetField)
      ) ?? -1
      if (!source || !target || outputSlot < 0 || inputSlot < 0 ||
          !source.connect(outputSlot, target, inputSlot)) {
        throw new Error(`Unsupported canonical connection: ${reference.targetId}`)
      }
    }
    for (const { node, entry, definition } of restored) {
      const outputs = entry.output as Record<string, Record<string, unknown>> | undefined
      for (const [index, port] of (definition.outputs ?? []).entries()) {
        const value = outputs?.[port.method]?.[port.field]
        if (value !== undefined) {
          node.setOutputData(index, value as Parameters<typeof node.setOutputData>[1])
        }
      }
    }
    loadedDocument = document
    loadedGraphId.value = selected.graph_id
  } catch (error) {
    if (!mounted || generation !== loadGeneration) return
    loadError.value = error instanceof Error ? error.message : 'Graph load failed'
  }
}

async function saveSelectedGraph(): Promise<void> {
  const selected = props.selectedGraph
  const currentGraph = graph
  const generation = loadGeneration
  if (!selected || !currentGraph || !loadedDocument ||
      loadedGraphId.value !== selected.graph_id) {
    throw new Error('Save requires a loaded selected graph')
  }
  const snapshot = currentGraph.asSerialisable()
  const document: GraphDocument = {}
  if ('__outputs' in loadedDocument) document.__outputs = loadedDocument.__outputs
  const newlyIdentified: Array<{ node: NonNullable<ReturnType<LGraph['getNodeById']>>, id: string }> = []
  const canonicalIds = new Map<string | number, string>()
  for (const serialized of snapshot.nodes) {
    const node = currentGraph.getNodeById(serialized.id)
    const definition = nodeCatalog.find(item =>
      `${item.category}/${item.className}` === node?.type
    )
    if (!node || !definition?.fields?.length || !definition.inputs?.length ||
        !node.inputs?.length) {
      throw new Error('Save requires registered, supported native nodes')
    }
    const [method] = canonicalPortFromName(node.inputs[0].name)
    if (method !== definition.inputs[0].method) {
      throw new Error('Save input method does not match the catalog')
    }
    const argumentsToSave: Record<string, unknown> = {}
    for (const field of definition.fields) {
      const value = serialized.properties?.[field.name]
       if (field.type === 'boolean'
         ? typeof value !== 'boolean'
         : typeof value !== 'string') {
        throw new Error(`Save requires a valid ${field.name} property`)
      }
      argumentsToSave[field.name] = value
    }
    const id = typeof node.id === 'string' ? node.id : createCanvasId()
    canonicalIds.set(node.id, id)
    const previous = loadedDocument[id] as Record<string, unknown> | undefined
    const previousDependencies = previous?.dependencies as Record<string, unknown> | undefined
    const previousValues = previousDependencies?.[method]
    if (previousDependencies &&
        (Object.keys(previousDependencies).some(key => key !== method) ||
         !previousValues || typeof previousValues !== 'object' ||
         Array.isArray(previousValues) ||
         Object.keys(previousValues).some(key => !(key in argumentsToSave)))) {
      throw new Error(`Unsupported canonical dependency content: ${id}`)
    }
    const settings = previous?.settings as Record<string, unknown> | undefined
    const metadata = previous?.meta_data as Record<string, unknown> | undefined
    const { connected_field_literals: _previousLiterals, ...otherMetadata } = metadata ?? {}
    document[id] = {
      ...previous,
      name: node.title,
      clas: definition.className,
      settings: { ...(settings ?? { data_session: { root: './' } }), cache_path: id },
      dependencies: { [method]: argumentsToSave },
      meta_data: {
        ...otherMetadata,
        visual_graph_location: {
          x: serialized.pos[0], y: serialized.pos[1],
          w: serialized.size[0], h: serialized.size[1]
        }
      }
    }
    if (typeof node.id !== 'string') newlyIdentified.push({ node, id })
  }
  for (const link of snapshot.links ?? []) {
    const source = currentGraph.getNodeById(link.origin_id)
    const target = currentGraph.getNodeById(link.target_id)
    const sourceName = source?.outputs[link.origin_slot]?.name
    const targetName = target?.inputs[link.target_slot]?.name
    if (!source || !target || !sourceName || !targetName) {
      throw new Error('Save requires registered native link endpoints')
    }
    const [sourceMethod, sourceField] = canonicalPortFromName(sourceName)
    const [targetMethod, targetField] = canonicalPortFromName(targetName)
    const sourceDefinition = nodeCatalog.find(item =>
      `${item.category}/${item.className}` === source.type
    )
    const targetDefinition = nodeCatalog.find(item =>
      `${item.category}/${item.className}` === target.type
    )
    if (!sourceDefinition?.outputs?.some(port =>
      port.method === sourceMethod && port.field === sourceField
    ) || !targetDefinition?.inputs?.some(port =>
      port.method === targetMethod && port.field === targetField
    )) {
      throw new Error('Save requires catalog-registered link endpoints')
    }
    const sourceId = canonicalIds.get(source.id)
    const targetId = canonicalIds.get(target.id)
    if (!sourceId || !targetId) throw new Error('Save requires canonical link identities')
    const entry = document[targetId] as Record<string, unknown>
    const dependencies = entry.dependencies as Record<string, Record<string, unknown>>
    const field = targetDefinition.fields?.find(item => item.name === targetField)
    const literal = target.properties[targetField]
    if (field?.widget === 'text' && typeof literal === 'string' && literal.length > 0 ||
        field?.widget === 'toggle' && typeof literal === 'boolean' &&
        isEditedToggle(target, targetField)) {
      const metadata = entry.meta_data as Record<string, unknown>
      const literals = (metadata.connected_field_literals ?? {}) as
        Record<string, Record<string, string | boolean>>
      literals[targetMethod] = { ...(literals[targetMethod] ?? {}), [targetField]: literal }
      metadata.connected_field_literals = literals
    }
    dependencies[targetMethod][targetField] =
      ['__ref', sourceId, sourceMethod, sourceField]
  }
  await props.connection.saveGraph(selected, document)
  if (!mounted || generation !== loadGeneration || graph !== currentGraph ||
      props.selectedGraph?.graph_id !== selected.graph_id ||
      loadedGraphId.value !== selected.graph_id) return
  if (newlyIdentified.length && snapshot.links?.length) {
    await loadSelectedGraph(selected)
    return
  } else {
    for (const { node, id } of newlyIdentified) {
      currentGraph.remove(node)
      addCanonicalNode(currentGraph, node, id)
    }
  }
  loadedDocument = document
}

async function submitSave(): Promise<void> {
  if (saving.value || running.value) return
  saving.value = true
  saveError.value = null
  try {
    await saveSelectedGraph()
  } catch (error) {
    saveError.value = error instanceof Error ? error.message : String(error)
  } finally {
    saving.value = false
  }
}

async function submitRun(): Promise<void> {
  if (running.value) return
  running.value = true
  saveError.value = null
  try {
    const selected = props.selectedGraph
    const currentGraph = graph
    const editor = graphCanvas
    const generation = loadGeneration
    if (!selected || !currentGraph ||
        !editor || !loadedDocument || loadedGraphId.value !== selected.graph_id) {
      throw new Error('Run requires a loaded working graph')
    }
    const selectedNodes = Object.values(editor.selected_nodes)
    if (selectedNodes.length !== 1) throw new Error('Run requires one selected node')
    const node = selectedNodes[0]
    const definition = nodeCatalog.find(item =>
      `${item.category}/${item.className}` === node.type
    )
    const method = definition?.methods?.[0]
    if (!definition?.fields?.length || !method || !definition.outputs?.length ||
        typeof node.id !== 'string' || !loadedDocument[node.id]) {
      throw new Error('Run requires a saved node with registered execution metadata')
    }
    const args = Object.fromEntries(definition.fields.map(field => {
      const property = node.properties[field.name]
      const slot = definition.inputs?.findIndex(port =>
        port.method === method && port.field === field.name
      ) ?? -1
      const value = typeof property === 'string' && property.length > 0 ||
          field.widget === 'toggle' && typeof property === 'boolean' &&
          isEditedToggle(node, field.name)
        ? property
        : slot >= 0 && node.isInputConnected(slot)
          ? node.getInputData(slot)
          : property
      return [field.name, value]
    }))
    const result = await props.connection.executeNode(
      selected, node.id, definition.className, method,
      definition.prepareArguments?.(args) ?? args
    )
    if (!mounted || generation !== loadGeneration || graph !== currentGraph ||
        props.selectedGraph?.graph_id !== selected.graph_id ||
        loadedGraphId.value !== selected.graph_id) return
    const output: Record<string, unknown> = {}
    for (const [index, port] of definition.outputs.entries()) {
      if (port.method !== method) {
        continue
      }
      if (!(port.field in result)) {
        if (port.optional) {
          node.setOutputData(index, undefined as Parameters<typeof node.setOutputData>[1])
          continue
        }
        throw new Error(`Run response missing ${method}.${port.field}`)
      }
      output[port.field] = result[port.field]
      node.setOutputData(index, result[port.field] as Parameters<typeof node.setOutputData>[1])
    }
    const previous = loadedDocument[node.id] as Record<string, unknown>
    loadedDocument[node.id] = {
      ...previous,
      output: { ...((previous.output as Record<string, unknown> | undefined) ?? {}),
        [method]: output }
    }
    graphCanvas?.setDirty(true, true)
  } catch (error) {
    saveError.value = error instanceof Error ? error.message : String(error)
  } finally {
    running.value = false
  }
}

onMounted(() => {
  const container = containerRef.value
  const canvas = canvasRef.value
  if (!container || !canvas) throw new Error('LiteGraph center view requires a mounted canvas')

  registerNodeCatalog()
  graph = new LGraph()
  graphCanvas = new LGraphCanvas(canvas, graph)
  const editor = graphCanvas
  detachTouchSupport = attachTouchSupport(canvas, editor)
  const resize = () => {
    const scale = window.devicePixelRatio || 1
    editor.resize(
      Math.round(container.clientWidth * scale),
      Math.round(container.clientHeight * scale)
    )
  }
  resizeObserver = new ResizeObserver(resize)
  resizeObserver.observe(container)
  resize()
  mounted = true
  stopSelectionWatch = watch(
    [
      () => props.selectedGraph?.graph_id ?? null,
      () => props.selectedGraph?.graph_name ?? null
    ],
    () => {
      const selected = props.selectedGraph
      if (selected) {
        void loadSelectedGraph(selected)
      } else {
        ++loadGeneration
        loadedGraphId.value = null
        loadError.value = null
      }
    },
    { immediate: true }
  )
})

onBeforeUnmount(() => {
  mounted = false
  ++loadGeneration
  stopSelectionWatch?.()
  resizeObserver?.disconnect()
  detachTouchSupport?.()
  detachTouchSupport = undefined
  graphCanvas?.stopRendering()
  graphCanvas?.unbindEvents()
  if (graph && graphCanvas) graph.detachCanvas(graphCanvas)
  if (LGraphCanvas.active_canvas === graphCanvas) LGraphCanvas.active_canvas = undefined
  if (canvasRef.value) delete (canvasRef.value as HTMLCanvasElement & { data?: LGraphCanvas }).data
  resizeObserver = undefined
  graphCanvas = undefined
  graph = undefined
})
</script>

<template>
  <div
    ref="container"
    class="absolute inset-0 min-h-0 bg-background"
    data-test-id="litegraph-center-view"
    :data-loaded-graph-id="loadedGraphId"
  >
    <canvas ref="canvas" class="block h-full w-full touch-none" data-test-id="litegraph-canvas" tabindex="0" />
    <div v-if="loadedGraphId"
          class="absolute right-3 top-3 z-20 flex gap-2">
      <AppButton data-test-id="litegraph-run" :loading="running" :disabled="running || saving" @click="submitRun">
        Run
      </AppButton>
      <AppButton data-test-id="litegraph-save" :loading="saving" :disabled="saving || running" @click="submitSave">
        Save
      </AppButton>
    </div>
    <p v-if="loadError" role="alert" class="absolute left-3 top-3 rounded bg-background p-2 text-xs text-foreground">
      {{ loadError }}
    </p>
    <p v-if="saveError" role="alert" class="absolute right-3 top-12 rounded bg-background p-2 text-xs text-error">
      {{ saveError }}
    </p>
  </div>
</template>

<style>
.litegraph.litecontextmenu {
  z-index: 30;
}
</style>
