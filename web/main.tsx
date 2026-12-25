import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { listen } from './api.ts';
import './base.css';
import { preferred, speak } from './i18n.ts';
import { docs, fail, receive, start, useStore } from './store.ts';

createRoot(document.getElementById('root')!).render(<App />);
listen(receive, (alive) => useStore.setState({ alive }));
speak(preferred()); // until the chosen one is known
start().catch(fail);

// Everything is saved as it is typed; this is for the last moment before the window closes.
window.addEventListener('beforeunload', (event) => {
  const unsaved = [...docs.values()].filter((doc) => !doc.readOnly && !doc.writeAtOnce());
  if (!unsaved.length) return;
  for (const doc of unsaved) void doc.write();
  event.preventDefault();
});
