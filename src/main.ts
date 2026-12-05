import { mount } from 'svelte';
import '@fontsource/roboto/400.css';
import '@fontsource/roboto/500.css';
import './styles/index.css';
import App from './App.svelte';
import { loadInstrumentSymbols } from './ui/branding';

const target = document.getElementById('app');

if (!target)
  throw new Error('Missing #app mount point');

void loadInstrumentSymbols();

export default mount(App, { target });
