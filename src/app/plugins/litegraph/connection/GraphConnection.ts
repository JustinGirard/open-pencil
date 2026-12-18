import type { FragmintGraphNode } from '@/app/plugins/fragmint/graphs/listGraphs'

// Issue #306: ordinary edits stay in LiteGraph; persistence exchanges whole graph documents only.
// Do not expose granular server graph mutations here. Explicit execution is the sole exception.

export type GraphSummary = FragmintGraphNode

export type GraphDocument = Record<string, unknown>

export abstract class GraphConnection {
  abstract listGraphs(): Promise<GraphSummary[]>
  abstract loadGraph(graph: GraphSummary): Promise<GraphDocument>
  abstract saveGraph(graph: GraphSummary, document: GraphDocument): Promise<void>
  abstract executeNode(
    graph: GraphSummary,
    nodeId: string,
    className: string,
    method: string,
    args: Record<string, unknown>
  ): Promise<Record<string, unknown>>
}
