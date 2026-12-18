import type { RouteRecordRaw } from 'vue-router'
import { defineComponent, h, shallowRef } from 'vue'

import { BasePlugin } from '@/app/plugins/base/BasePlugin'
import type { CenterViewContribution, LeftPanelSectionContribution, WorkspaceVisibilityContext } from '@/app/plugins/base/pluginTypes'
import type { GraphSummary } from '@/app/plugins/litegraph/connection/GraphConnection'
import { NodeMcpGraphConnection } from '@/app/plugins/litegraph/connection/NodeMcpGraphConnection'
import LiteGraphCenterView from '@/app/plugins/litegraph/views/LiteGraphCenterView.vue'
import LiteGraphLeftSection from '@/app/plugins/litegraph/views/LiteGraphLeftSection.vue'

export class LiteGraphPlugin extends BasePlugin {
  readonly id = 'litegraph'
  readonly routes: RouteRecordRaw[] = []
  private readonly connection = new NodeMcpGraphConnection()
  readonly selectedGraph = shallowRef<GraphSummary | null>(null)
  private readonly leftSection = defineComponent({
    name: 'LiteGraphConnectedLeftSection',
    setup: () => () => h(LiteGraphLeftSection, {
      selectedGraphId: this.selectedGraph.value?.graph_id ?? null,
      onSelectGraph: (graph: GraphSummary) => {
        this.selectedGraph.value = graph
      }
    })
  })
  private readonly centerView = defineComponent({
    name: 'LiteGraphConnectedCenterView',
    setup: () => () => h(LiteGraphCenterView, {
      connection: this.connection,
      selectedGraph: this.selectedGraph.value
    })
  })
  readonly leftSections: readonly LeftPanelSectionContribution[] = [
    { id: 'litegraph.navigation', component: this.leftSection }
  ]
  readonly centerViews: readonly CenterViewContribution[] = [
    {
      id: 'litegraph.center',
      component: this.centerView,
      match: ({ route }) => route.query.center_plugin === 'litegraph'
    }
  ]
  readonly workspaceVisibility = ({ route }: WorkspaceVisibilityContext) =>
    route.query.center_plugin === 'litegraph'
      ? { hidePagesAndLayers: true, hideRightPanel: true }
      : null
}
