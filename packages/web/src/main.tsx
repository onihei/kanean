import React from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.js'
import { drawsWindowBar } from './lib/shell.js'
import { finishWriting, leaveScreen } from './lib/unsaved.js'
import { normalizeLegacyTabParam } from './nav/route.js'
import { trackScroll } from './nav/scroll.js'
import { ignoreStrayClicks } from './ui/clicks.js'
import './styles/app.css'

// 旧形式 `?tab=…` のディープリンクを hash ルートへ読み替えてから描画する（issue #129）。
normalizeLegacyTabParam()

if (drawsWindowBar) document.documentElement.dataset.window = 'mac'
window.finishWriting = finishWriting
window.leaveScreen = leaveScreen
ignoreStrayClicks()
trackScroll()

const root = document.getElementById('root')
if (!root) throw new Error('#root not found')

createRoot(root).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
