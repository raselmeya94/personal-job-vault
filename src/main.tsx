import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import {Toaster} from './lib/notify.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <>
    <App />
    <Toaster />
  </>
);
