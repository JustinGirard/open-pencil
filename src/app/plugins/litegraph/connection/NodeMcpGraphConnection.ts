import { listFragmintGraphs } from '@/app/plugins/fragmint/graphs/listGraphs'
// Issue #306: persist whole graph documents through this facade; no per-node/edge server operations.
import {
  executeFragmintGraphNode,
  getFragmintGraphSnapshot,
  saveFragmintGraphSnapshot
} from '@/app/plugins/fragmint/storage/connector'
import {
  GraphConnection,
  type GraphDocument,
  type GraphSummary
} from '@/app/plugins/litegraph/connection/GraphConnection'

export class NodeMcpGraphConnection extends GraphConnection {
  override listGraphs(): Promise<GraphSummary[]> {
    return listFragmintGraphs()
  }

  override loadGraph(graph: GraphSummary): Promise<GraphDocument> {
    if (!graph.graph_id || !graph.graph_name) {
      throw new Error('Selected graph requires graph_id and graph_name')
    }
    return getFragmintGraphSnapshot(
      `<gid-${graph.graph_id}->/`,
      `executions/${graph.graph_name}.json`
    )
  }

  override saveGraph(graph: GraphSummary, document: GraphDocument): Promise<void> {
    if (!graph.graph_id || !graph.graph_name || !graph.root_path) {
      throw new Error('Whole-graph Save requires a registered graph ID, name and root path')
    }
    return saveFragmintGraphSnapshot(
      graph.graph_id, graph.graph_name, graph.root_path, document
    )
  }

  override executeNode(
    graph: GraphSummary,
    nodeId: string,
    className: string,
    method: string,
    args: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    if (!graph.graph_id || !nodeId || !className || !method) {
      throw new Error('Run requires graph, node, class and method identities')
    }
    return executeFragmintGraphNode(graph.graph_id, nodeId, className, method, args)
  }
}
