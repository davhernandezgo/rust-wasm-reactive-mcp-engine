import { render } from 'solid-js/web';
import App from './presentation/App.tsx';
import './index.css';

const root = document.getElementById('root');
if (root !== null) {
  render(() => <App />, root);
}
