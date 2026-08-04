/** @type {import('tailwindcss').Config} */
module.exports = {
    content: [
        "./index.html",
        "./src/**/*.{html,js,css}"
    ],
    theme: {
        extend: {
            colors: {
                // Background colors
                'bg-primary': '#0e1014',
                'bg-secondary': '#16181e',
                'bg-tertiary': '#1a1e26',

                // Text colors
                'text-primary': '#e2e8f0',
                'text-secondary': '#94a3b8',
                'text-accent': '#38bdf8',

                // Entity type colors
                'entity-objective': '#10b981',
                'entity-outcome': '#3b82f6',
                'entity-aircraft': '#f59e0b',
                'entity-vehicle': '#84cc16',
                'entity-ship': '#06b6d4',
                'entity-building': '#a855f7',

                // State colors
                'state-selected': '#2563eb',
                'state-hover': '#2b303f',
                'state-warning': '#f59e0b',
                'state-error': '#ef4444',
                'state-success': '#10b981',
            }
        },
    },
    plugins: [],
}
