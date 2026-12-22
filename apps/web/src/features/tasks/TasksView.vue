<script setup lang="ts">
// TasksView: route dispatcher for the redesigned Task Console.
//   - /tasks              → TaskListPage (overview + scheduler table)
//   - /tasks/new          → TaskFormPage (create mode)
//   - /tasks/:taskId/edit → TaskFormPage (edit mode)
//   - /tasks/:taskId      → TaskDetailView (runs & config tabs)
import { computed, onMounted, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { Task } from '../../api/tasks'
import { useOpenTabsStore } from '../../stores/openTabs'
import { useTasksStore } from '../../stores/tasks'
import TaskDetailView from './TaskDetailView.vue'
import TaskFormPage from './TaskFormPage.vue'
import TaskListPage from './TaskListPage.vue'

const route = useRoute()
const router = useRouter()
const tasksStore = useTasksStore()
const openTabs = useOpenTabsStore()

onMounted(async () => {
  await tasksStore.loadTasks()
})

// Keep open tab titles aligned with latest task titles
watch(
  () => tasksStore.tasks.map((entry) => `${entry.id}:${entry.title}`).join(','),
  () => {
    for (const task of tasksStore.tasks) {
      openTabs.updateTaskTitle(task.id, task.title)
    }
  },
)

const isNewRoute = computed(() => route.name === 'task-new')
const isEditRoute = computed(() => route.name === 'task-edit')

const routeTaskId = computed<number | null>(() => {
  if (route.params.taskId === undefined) return null
  const id = Number(route.params.taskId)
  return Number.isNaN(id) || id <= 0 ? null : id
})

function onTaskSaved(task: Task) {
  void router.push({ name: 'task-detail', params: { taskId: task.id } })
}

function onCancelForm() {
  if (isEditRoute.value && routeTaskId.value) {
    void router.push({ name: 'task-detail', params: { taskId: routeTaskId.value } })
  } else {
    void router.push({ name: 'tasks' })
  }
}

function onTaskDeleted() {
  void router.push({ name: 'tasks' })
}
</script>

<template>
  <TaskFormPage
    v-if="isNewRoute"
    @saved="onTaskSaved"
    @cancel="onCancelForm"
  />
  <TaskFormPage
    v-else-if="isEditRoute && routeTaskId"
    :key="`edit-${routeTaskId}`"
    :task-id="routeTaskId"
    @saved="onTaskSaved"
    @cancel="onCancelForm"
  />
  <TaskDetailView
    v-else-if="routeTaskId"
    :key="`detail-${routeTaskId}`"
    :task-id="routeTaskId"
    @deleted="onTaskDeleted"
  />
  <TaskListPage v-else />
</template>
