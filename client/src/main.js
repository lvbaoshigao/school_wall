import { createApp } from 'vue'
import { createPinia } from 'pinia'
import router from './router'
import App from './App.vue'
import './styles/global.css'
import { initializePerformanceMode } from './utils/performance'

const disposePerformance = initializePerformanceMode()
if (import.meta.hot) import.meta.hot.dispose(disposePerformance)

const app = createApp(App)
app.use(createPinia())
app.use(router)
app.mount('#app')
