import { createRoot } from 'react-dom/client';
import { applyTheme, currentTheme } from './theme';
import { App } from './App';
import './styles.css';
import './resize';

applyTheme(currentTheme());
createRoot(document.getElementById('root')!).render(<App />);
