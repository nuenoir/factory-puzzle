// First, before anything reads storage. React Native has no `localStorage`, so
// without this every streak is lost when the Android app closes. On the web it
// does nothing and the browser's own is used.
import 'expo-sqlite/localStorage/install'

import { registerRootComponent } from 'expo'

import App from './App'

registerRootComponent(App)
