import { LGraphNode, LiteGraph } from '@comfyorg/litegraph'
import { canonicalPortName } from '@/app/plugins/litegraph/connection/canonicalIdentity'

// Issue #306 A13: keep every node's schema/method metadata here. One generic
// constructor and type-driven field/port/execution path serve all node classes;
// never add per-class editors, Run handlers or persistence branches.

interface NodeField {
  name: string
  type: 'string' | 'boolean'
  defaultValue: string | boolean
  widget?: 'toggle' | 'text'
  method: string
  label: string
  portType: string | 0
}

interface NodePort {
  method: string
  field: string
  label: string
  type: string | 0
  optional?: boolean
}

export interface NodeDefinition {
  className: string
  title: string
  category: string
  methods?: readonly string[]
  fields?: readonly NodeField[]
  inputs?: readonly NodePort[]
  outputs?: readonly NodePort[]
  prepareArguments?: (values: Record<string, unknown>) => Record<string, unknown>
}

const mergeListFields: readonly NodeField[] = [
  { name: 'accumulate', type: 'boolean', defaultValue: false, widget: 'toggle', method: 'collect', label: 'Accumulate', portType: 0 },
  { name: 'merge', type: 'boolean', defaultValue: true, widget: 'toggle', method: 'collect', label: 'Merge', portType: 0 },
  { name: 'as_string', type: 'boolean', defaultValue: false, widget: 'toggle', method: 'collect', label: 'As String', portType: 0 },
  ...Array.from({ length: 10 }, (_, index): NodeField => ({
    name: `v${index + 1}`, type: 'string', defaultValue: '', widget: 'text',
    method: 'collect', label: `V${index + 1}`, portType: 0
  }))
]

// A connected toggle needs to distinguish a native edit from its untouched default.
const editedToggles = new WeakMap<LGraphNode, Set<string>>()

export function markEditedToggle(node: LGraphNode, field: string): void {
  const fields = editedToggles.get(node) ?? new Set<string>()
  fields.add(field)
  editedToggles.set(node, fields)
}

export function isEditedToggle(node: LGraphNode, field: string): boolean {
  return editedToggles.get(node)?.has(field) ?? false
}

export const nodeCatalog: readonly NodeDefinition[] = [
  {
    className: 'MergeList',
    title: 'Merge List',
    category: 'Fragmint',
    methods: ['collect'],
    fields: mergeListFields,
    get inputs() { return mergeListFields.map(field => ({
      method: field.method, field: field.name, label: field.label, type: field.portType
    })) },
    outputs: [
      { method: 'collect', field: 'list', label: 'List', type: 0 },
      ...Array.from({ length: 10 }, (_, index) => ({
        method: 'collect', field: `v${index + 1}`, label: `V${index + 1}`,
        type: 0, optional: true
      }))
    ],
    prepareArguments(values) {
      return {
        query: Array.from({ length: 10 }, (_, index) => values[`v${index + 1}`])
          .filter(value => value !== null && value !== undefined),
        accumulate: values.accumulate, merge: values.merge, as_string: values.as_string
      }
    }
  },
  { className: 'ReplicateCachingComponent', title: 'Replicate', category: 'Fragmint' }
]

let catalogRegistered = false

export function registerNodeCatalog(): void {
  if (catalogRegistered) return

  for (const definition of nodeCatalog) {
    const type = `${definition.category}/${definition.className}`

    if (LiteGraph.registered_node_types[type]) {
      throw new Error(`LiteGraph node type already registered: ${type}`)
    }
  }

  for (const definition of nodeCatalog) {
    const type = `${definition.category}/${definition.className}`

    class CatalogNode extends LGraphNode {
      static title = definition.title

      constructor() {
        super(definition.title)
        for (const field of definition.fields ?? []) {
          const value = Array.isArray(field.defaultValue)
            ? [...field.defaultValue]
            : field.defaultValue
          this.addProperty(field.name, value, field.type)
          this.addInput(canonicalPortName(field.method, field.name), field.portType, {
            label: field.label
          })
          if (field.widget === 'toggle') {
            this.addWidget('toggle', field.name, value as boolean,
              (_value, _canvas, node) => markEditedToggle(node, field.name), field.name)
          }
        }
        // Text widgets follow toggles so existing native toggle positions remain stable.
        for (const field of definition.fields ?? []) {
          if (field.widget === 'text') {
            this.addWidget('text', field.name, '', field.name)
          }
        }
        for (const port of definition.outputs ?? []) {
          this.addOutput(canonicalPortName(port.method, port.field), port.type, {
            label: port.label
          })
        }
        this.serialize_widgets = true
      }
    }

    LiteGraph.registerNodeType(type, CatalogNode)
  }

  catalogRegistered = true
}
