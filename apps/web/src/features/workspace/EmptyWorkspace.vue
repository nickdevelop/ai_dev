<script setup lang="ts">
// EmptyWorkspace (Type 05 · 独立聚焦页): the workbench with nothing open yet.
import { useRouter } from 'vue-router'
import { ArrowRight } from '@element-plus/icons-vue'

const router = useRouter()

function goToNewSession() {
  void router.push({ name: 'session-new-global' })
}
</script>

<template>
  <section class="focused-stage" aria-label="未选择内容">
    <div class="focused-card focused-card--wide empty-workspace">
      <header class="focused-card-head">
        <span class="stage-glyph" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="4 17 10 11 4 5" />
            <line x1="12" y1="19" x2="20" y2="19" />
          </svg>
        </span>
        <span class="stage-tag">工程工作台</span>
        <el-tag class="stage-status" type="success" disable-transitions>就绪</el-tag>
      </header>

      <div class="focused-card-body">
        <h1 class="main-title">工作台就绪</h1>
        <p class="subtitle">从左侧选择一个项目或会话，或通过快捷方式直接开启协作</p>

        <div class="quick-actions">
          <el-button type="primary" :icon="ArrowRight" class="action-btn" @click="goToNewSession">
            新建 Agent 会话
            <kbd class="key-hint">Ctrl+N</kbd>
          </el-button>
        </div>
      </div>

      <footer class="stage-footer">
        <span>快捷键</span>
        <span class="meta-divider" aria-hidden="true">·</span>
        <span>Ctrl+N 新建会话</span>
        <span class="meta-divider" aria-hidden="true">·</span>
        <span>Pi SDK &amp; ACP 引擎就绪</span>
      </footer>
    </div>
  </section>
</template>

<style scoped>
.stage-glyph {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  margin-bottom: 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface);
  color: var(--color-accent);
}
.stage-tag { display: block; font-size: var(--text-size-12); font-weight: 500; color: var(--color-text); }
.stage-status { margin-top: 8px; }
.main-title { margin: 0; font-size: var(--text-size-20); font-weight: 600; letter-spacing: -0.012em; line-height: 1.3; color: var(--color-text); }
.subtitle { margin: 0; font-size: var(--text-size-12); line-height: 1.5; color: var(--color-text-muted); }
.quick-actions { display: flex; flex-direction: column; align-items: stretch; gap: 8px; margin-top: 8px; }
.action-btn { justify-content: flex-start; width: 100%; }
.key-hint { margin-left: 8px; padding: 0 5px; height: 16px; line-height: 14px; border: 1px solid var(--color-border); border-radius: var(--radius); background: var(--color-surface-muted); font-family: var(--font-mono); font-size: var(--text-size-10); color: var(--color-text-muted); }
.stage-footer { display: flex; align-items: center; justify-content: center; gap: 8px; padding: 8px 16px; border-top: 1px solid var(--color-border); background: var(--color-surface-muted); font-family: var(--font-mono); font-size: var(--text-size-11); color: var(--color-text-muted); }
.meta-divider { color: var(--color-border); }
</style>
