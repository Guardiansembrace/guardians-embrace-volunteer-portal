import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
    plugins: [react()],
    test: {
        globals: true,
        environment: 'jsdom',
        setupFiles: ['./src/setupTests.ts'],
        // Pin the API address so a developer's local .env (which may point at a
        // different port) can't change what the URL assertions expect.
        env: {
            VITE_API_URL: '',
            VITE_API_PROTOCOL: 'http',
            VITE_API_HOST: 'localhost',
            VITE_API_PORT: '8081',
        },
        coverage: {
            reporter: ['text', 'html'],
            exclude: [
                'node_modules/',
                'src/setupTests.ts',
            ],
        },
    },
});
