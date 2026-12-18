import type { LGraph, LGraphNode } from '@comfyorg/litegraph'

export function addCanonicalNode(graph: LGraph, node: LGraphNode, id: string): void {
  if (!id || graph.getNodeById(id)) {
    throw new Error(`Missing or duplicate canonical node ID: ${id}`)
  }
  node.id = id
  graph.add(node)
  if (graph.getNodeById(id) !== node) {
    throw new Error(`LiteGraph did not retain canonical node ID: ${id}`)
  }
}

export function canonicalPortName(method: string, field: string): string {
  if (!method || !field) throw new Error('Canonical port requires method and field')
  return JSON.stringify([method, field])
}

export function canonicalPortFromName(name: string): [string, string] {
  const value: unknown = JSON.parse(name)
  if (
    !Array.isArray(value) || value.length !== 2 ||
    value.some(part => typeof part !== 'string' || !part)
  ) {
    throw new Error(`Invalid canonical port name: ${name}`)
  }
  return value as [string, string]
}
