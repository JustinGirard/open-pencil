import { LGraphCanvas } from '@comfyorg/litegraph'

// Only gestures missing from native LiteGraph are handled here.
export function attachTouchSupport(canvas: HTMLCanvasElement, editor: LGraphCanvas): () => void {
  const touches = new Map<number, [number, number]>()
  let hold: ReturnType<typeof setTimeout> | undefined
  let start: [number, number] | undefined
  let held = false
  let pinching = false
  let suppressClick = false
  let distance = 0

  const clearHold = () => {
    if (hold !== undefined) clearTimeout(hold)
    hold = undefined
  }

  const releaseNativePointer = () => {
    // reset runs native finally callbacks and releases native pointer capture.
    editor.pointer.reset()
    editor.linkConnector.reset(true)
    editor.dragging_canvas = false
    editor.isDragging = false
    editor.last_mouse_dragging = false
    editor.last_click_position = null
    editor.setDirty(true, true)
  }

  const separation = () => {
    const [[ax, ay], [bx, by]] = [...touches.values()]
    return Math.hypot(ax - bx, ay - by)
  }

  const onDown = (event: PointerEvent) => {
    suppressClick = false
    if (event.pointerType !== 'touch') return
    if (event.target !== canvas) return
    if (touches.size === 0) {
      held = false
      pinching = false
      start = [event.clientX, event.clientY]
      touches.set(event.pointerId, start)
      clearHold()
      hold = setTimeout(() => {
        hold = undefined
        if (!start || touches.size !== 1 || pinching) return
        held = true
        suppressClick = true
        releaseNativePointer()
        const menuEvent = new MouseEvent('contextmenu', {
          clientX: start[0], clientY: start[1], bubbles: true, cancelable: true
        })
        editor.adjustMouseEvent(menuEvent)
        LGraphCanvas.active_canvas = editor
        editor.processContextMenu(
          editor.graph?.getNodeOnPos(menuEvent.canvasX, menuEvent.canvasY) ?? undefined,
          menuEvent
        )
      }, 550)
      return // Let native LiteGraph receive the first finger and pan/edit normally.
    }

    touches.set(event.pointerId, [event.clientX, event.clientY])
    clearHold()
    if (!pinching && touches.size === 2) {
      pinching = true
      suppressClick = true
      releaseNativePointer()
      distance = separation()
    }
    if (pinching) {
      event.preventDefault()
      event.stopImmediatePropagation()
    }
  }

  const onMove = (event: PointerEvent) => {
    if (event.pointerType !== 'touch' || !touches.has(event.pointerId)) return
    touches.set(event.pointerId, [event.clientX, event.clientY])
    if (held) {
      event.preventDefault()
      event.stopImmediatePropagation()
      return
    }
    if (!pinching) {
      if (start && Math.hypot(event.clientX - start[0], event.clientY - start[1]) > 10)
        clearHold()
      return // Native movement, including single-finger panning, is unchanged.
    }
    event.preventDefault()
    event.stopImmediatePropagation()
    if (touches.size !== 2) return
    const next = separation()
    if (distance > 0 && next > 0) {
      const [[ax, ay], [bx, by]] = [...touches.values()]
      editor.setZoom(editor.ds.scale * next / distance, [(ax + bx) / 2, (ay + by) / 2])
    }
    distance = next
  }

  const onEnd = (event: PointerEvent) => {
    if (event.pointerType !== 'touch' || !touches.has(event.pointerId)) return
    clearHold()
    touches.delete(event.pointerId)
    if (pinching && touches.size === 2) {
      distance = separation()
    }
    if (held || pinching) {
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    if (touches.size === 0) {
      held = false
      pinching = false
      start = undefined
      distance = 0
    }
    // After a pinch, the remaining finger is suppressed until release; a
    // subsequent new gesture again belongs to native LiteGraph.
  }

  const onClick = (event: MouseEvent) => {
    if (!suppressClick) return
    suppressClick = false
    event.preventDefault()
    event.stopImmediatePropagation()
  }

  window.addEventListener('pointerdown', onDown, true)
  window.addEventListener('pointermove', onMove, true)
  window.addEventListener('pointerup', onEnd, true)
  window.addEventListener('pointercancel', onEnd, true)
  document.addEventListener('click', onClick, true)
  return () => {
    clearHold()
    touches.clear()
    window.removeEventListener('pointerdown', onDown, true)
    window.removeEventListener('pointermove', onMove, true)
    window.removeEventListener('pointerup', onEnd, true)
    window.removeEventListener('pointercancel', onEnd, true)
    document.removeEventListener('click', onClick, true)
  }
}
