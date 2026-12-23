import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { cloudflare } from "@cloudflare/vite-plugin";
import { existsSync, rmSync } from "node:fs";
import { resolve } from "node:path";

function removeGeneratedDevVars() {
	return {
		name: "remove-generated-dev-vars",
		apply: "build" as const,
		closeBundle() {
			const generatedDevVars = resolve("dist/my_auction_docs/.dev.vars");
			if (existsSync(generatedDevVars)) rmSync(generatedDevVars);
		},
	};
}

export default defineConfig({
	plugins: [react(), cloudflare({ remoteBindings: false }), removeGeneratedDevVars()],
	build: {
		rollupOptions: {
			output: {
				manualChunks(id) {
					if (!id.includes('node_modules')) return undefined;
					if (/[\\/]node_modules[\\/](react|react-dom|react-router|react-router-dom|zustand)[\\/]/.test(id)) return 'react-vendor';
					return undefined;
				},
			},
		},
	},
	server: {
		watch: {
			ignored: ["**/.tmp/**"],
		},
		headers: {
			// Google Identity Services 팝업이 window.closed 등을 체크할 수 있도록 허용
			"Cross-Origin-Opener-Policy": "same-origin-allow-popups",
			"Content-Security-Policy": "frame-ancestors 'self' http://127.0.0.1:5173 http://127.0.0.1:5174;",
		},
	},
});
