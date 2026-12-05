/**
 * Application Entry Point
 *
 * Imports React rendering utilities, the main App component,
 * and the global stylesheet before mounting the application.
 */

import { createRoot } from 'react-dom/client';

// Main application component.
import App from './App.tsx';

// Global CSS styles and theme configurations.
import './index.css';

/**
 * Find the root HTML element and initialize the React application.
 *
 * The non-null assertion (!) indicates that the root element
 * is expected to exist in the application's HTML document.
 */
const rootElement = document.getElementById('root')!;

/**
 * Create the React root and render the main application.
 *
 * All application components are rendered inside this root element.
 */
const root = createRoot(rootElement);

root.render(
  <App />
);
