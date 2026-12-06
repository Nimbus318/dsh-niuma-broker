import React from 'react'
import {
  clearDraft,
  consumeResumeChatPendingEffects,
  getDraft,
  getDraftSources,
  getResumeChatState,
  hasAnyResumeChatStreaming,
  invalidateDraftsBySource,
  migrateResumeChatScope,
  registerResumeChatCallbacks,
  resetResumeChatStore,
  setDraft,
  setResumeChatState,
  sourceMatchesForgotten,
  startResumeChatStream,
  stopResumeChatStream,
  subscribeDraft,
  subscribeResumeChat,
  subscribeResumeChatStreaming,
} from './draft-store.js'

export function usePersistedDraft(key, initialValue = '') {
  const initialRef = React.useRef(initialValue)
  initialRef.current = initialValue

  const [localValue, setLocalValue] = React.useState(initialValue)
  const storedValue = React.useSyncExternalStore(
    React.useCallback(listener => subscribeDraft(key, listener), [key]),
    () => (key ? getDraft(key, initialRef.current) : localValue),
    () => initialRef.current,
  )

  const setValue = React.useCallback((nextOrFn, options = null) => {
    if (!key) {
      setLocalValue(nextOrFn)
      return
    }
    const cur = getDraft(key, initialRef.current)
    const next = typeof nextOrFn === 'function' ? nextOrFn(cur) : nextOrFn
    setDraft(key, next, options)
  }, [key])

  const clearValue = React.useCallback(() => {
    if (!key) {
      setLocalValue(initialRef.current)
      return
    }
    clearDraft(key)
  }, [key])

  return [key ? storedValue : localValue, setValue, clearValue]
}

export function useResumeChatStore(resumeId = 'default') {
  return React.useSyncExternalStore(
    React.useCallback(listener => subscribeResumeChat(resumeId, listener), [resumeId]),
    () => getResumeChatState(resumeId),
    () => getResumeChatState(resumeId),
  )
}

export function useHasResumeChatStreaming() {
  return React.useSyncExternalStore(
    subscribeResumeChatStreaming,
    hasAnyResumeChatStreaming,
    () => false,
  )
}

export {
  consumeResumeChatPendingEffects,
  getDraft,
  getDraftSources,
  invalidateDraftsBySource,
  migrateResumeChatScope,
  registerResumeChatCallbacks,
  resetResumeChatStore,
  setResumeChatState,
  sourceMatchesForgotten,
  startResumeChatStream,
  stopResumeChatStream,
}
