import type { Alias, Plugin } from 'vite'

import { resolve } from 'node:path'
import vue from '@vitejs/plugin-vue'
import { transformModule } from '@zeus-js/compiler'
import { configDefaults, defineConfig } from 'vitest/config'

import { entries } from './scripts/config/aliases'

const canaryCapabilitiesTest =
  'packages/zeus-compat/__tests__/canary-capabilities.spec.ts'

// Zeus package default node entry is CJS-like but published as ESM. Use the
// bundler ESM entry so zeus and compiled templates share one runtime-dom graph.
const zeusEsmPath = resolve(
  process.cwd(),
  'node_modules/@zeus-js/zeus/dist/zeus.esm-bundler.js',
)

const zeusBundlerEsmPath = resolve(
  process.cwd(),
  'node_modules/@zeus-js/zeus/dist/zeus.esm-bundler.js',
)

// ESM bundler imports @zeus-js/runtime-dom which also has a CJS index.js.
// Alias it to its ESM bundle so transitive deps resolve correctly in jsdom.
const runtimeDomEsmPath = resolve(
  process.cwd(),
  'node_modules/@zeus-js/runtime-dom/dist/runtime-dom.esm-bundler.js',
)

const showcaseSharedPath = resolve(
  process.cwd(),
  'examples/showcase-shared/src/index.ts',
)

function advancedComponentsCompiler(): Plugin {
  return {
    name: 'zeus:advanced-components-test-compiler',
    enforce: 'pre',
    transform(code, id) {
      if (
        !/[\\/]packages[\\/]advanced[\\/][^\\/]+[\\/]src[\\/].*\.tsx$/.test(id)
      ) {
        return null
      }

      const result = transformModule({
        source: code,
        filename: id,
        target: 'dom',
        runtimeModule: '@zeus-js/runtime-dom',
        delegateEvents: true,
        sourceMap: true,
      })
      const diagnostic = result.diagnostics.find(
        entry => entry.severity === 'error',
      )

      if (diagnostic) {
        throw new Error(`${diagnostic.code}: ${diagnostic.message}`)
      }

      return {
        code: result.code,
        map: result.map,
      }
    },
  }
}

/**
 * Compiles the headless component sources with the Zeus DOM transform.
 *
 * The specs under `examples/headless/__tests__` mount the real custom elements,
 * so the component sources must reach the test run already compiled: left as
 * plain `.tsx` they hit `ZEUS_JSX_COMPILATION_REQUIRED`. Upstream `zeus` runs
 * the same sources through `compileTestViews` for exactly this reason.
 */
function headlessComponentsCompiler(): Plugin {
  return {
    name: 'zeus:headless-components-test-compiler',
    enforce: 'pre',
    transform(code, id) {
      const filename = id.replace(/[?#].*$/, '')

      if (!/[\\/]examples[\\/]headless[\\/]src[\\/].*\.tsx$/.test(filename)) {
        return null
      }

      const result = transformModule({
        source: code,
        filename,
        target: 'dom',
        runtimeModule: '@zeus-js/runtime-dom',
        delegateEvents: true,
        sourceMap: true,
      })
      const diagnostic = result.diagnostics.find(
        entry => entry.severity === 'error',
      )

      if (diagnostic) {
        throw new Error(`${diagnostic.code}: ${diagnostic.message}`)
      }

      return {
        code: result.code,
        map: result.map,
      }
    },
  }
}

/**
 * Compiles `e2e/**\/*.native.tsx` fixtures with the Zeus DOM transform.
 *
 * The cross-host contract matrix consumes components through the Native host
 * too, and that host must be produced by the real compiler: hand-written DOM
 * would hide the event/attribute binding rules Native consumers depend on.
 */
function nativeContractCompiler(): Plugin {
  return {
    name: 'zeus:native-contract-compiler',
    enforce: 'pre',
    transform(code, id) {
      if (!/[\\/]e2e[\\/].*\.native\.tsx$/.test(id)) return null

      const result = transformModule({
        source: code,
        filename: id,
        target: 'dom',
        runtimeModule: '@zeus-js/runtime-dom',
        delegateEvents: true,
        sourceMap: true,
      })
      const diagnostic = result.diagnostics.find(
        entry => entry.severity === 'error',
      )

      if (diagnostic) {
        throw new Error(`${diagnostic.code}: ${diagnostic.message}`)
      }

      return {
        code: result.code,
        map: result.map,
      }
    },
  }
}

/**
 * Resolves `@zeus-web/<pkg>/react|vue|wc/auto` to the built dist entry.
 *
 * The cross-host contract matrix consumes the same wrapper sub-paths a real
 * application imports, so the aliases point at `dist` instead of source.
 */
function crossHostWrapperAliases(): Alias[] {
  const primitives = ['dialog', 'form-field', 'input', 'popover', 'select']
  const advanced = ['data-grid']
  const aliases: Alias[] = []

  for (const pkg of primitives) {
    for (const framework of ['react', 'vue'] as const) {
      aliases.push({
        find: new RegExp(`^@zeus-web/${pkg}/${framework}$`),
        replacement: resolve(
          process.cwd(),
          `packages/primitives/${pkg}/dist/${framework}/index.js`,
        ),
      })
    }
  }

  for (const pkg of advanced) {
    for (const framework of ['react', 'vue'] as const) {
      aliases.push({
        find: new RegExp(`^@zeus-web/${pkg}/${framework}$`),
        replacement: resolve(
          process.cwd(),
          `packages/advanced/${pkg}/dist/${framework}/index.js`,
        ),
      })
    }
  }

  return aliases
}

function createDataGridRuntimeAliases(
  additionalAliases: Alias[] = [],
): Alias[] {
  const workspaceAliases: Alias[] = Object.entries(entries).map(
    ([find, replacement]) => ({
      find,
      replacement,
    }),
  )

  return [
    {
      find: /^@zeus-js\/zeus$/,
      replacement: zeusBundlerEsmPath,
    },
    {
      find: /^@zeus-js\/runtime-dom$/,
      replacement: runtimeDomEsmPath,
    },
  ].concat(additionalAliases, workspaceAliases)
}

export default defineConfig({
  define: {
    __DEV__: true,
    __TEST__: true,
  },

  oxc: {
    jsx: {
      runtime: 'automatic',
      importSource: '@zeus-js/zeus',
    },
  },

  resolve: {
    alias: entries,
  },

  test: {
    server: {
      deps: {
        inline: ['@zeus-js/web-c-runtime'],
      },
    },
    globals: true,
    pool: 'threads',
    setupFiles: 'scripts/config/setup-vitest.ts',

    sequence: {
      hooks: 'list',
    },

    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      include: [
        'packages/*/src/**',
        'packages/primitives/*/src/**',
        'packages/advanced/*/src/**',
      ],
      exclude: [],
    },

    projects: [
      {
        extends: true,
        plugins: [headlessComponentsCompiler()],
        test: {
          name: 'unit',
          include: [
            'packages/**/*.test.ts',
            'packages/**/*.spec.ts',
            'packages/**/*.test.tsx',
            'packages/**/*.spec.tsx',
            'scripts/checks/__tests__/**/*.test.ts',
            'scripts/checks/__tests__/**/*.spec.ts',
            'scripts/checks/contract/__tests__/**/*.test.ts',
            'scripts/checks/contract/__tests__/**/*.spec.ts',
            'scripts/commands/__tests__/**/*.test.ts',
            'scripts/commands/__tests__/**/*.spec.ts',
            'scripts/docs/__tests__/**/*.test.ts',
            'scripts/docs/__tests__/**/*.spec.ts',
            'scripts/checks/__tests__/showcase-metadata/**/*.test.ts',
            'scripts/checks/__tests__/showcase-metadata/**/*.spec.ts',
            'examples/ai-host/__tests__/**/*.spec.ts',
            // Headless component library. Each spec builds its own JSDOM, so
            // they run in the `unit` project rather than `unit-jsdom`.
            'examples/headless/__tests__/**/*.spec.tsx',
            'examples/showcase-shared/src/__tests__/**/*.spec.ts',
          ],
          exclude: [
            ...configDefaults.exclude,
            '**/e2e/**',
            // zeus-compat imports DOM runtime APIs and runs in jsdom.
            'packages/zeus-compat/**',
            // radio-group WC tests require jsdom, run in unit-jsdom instead.
            'packages/primitives/radio-group/__tests__/**',
            // select WC runtime tests require jsdom, run in unit-jsdom instead.
            'packages/primitives/select/__tests__/**',
            // input WC runtime tests require jsdom, run in unit-jsdom instead.
            'packages/primitives/input/__tests__/input-runtime.spec.ts',
            // GenUI mounts real custom elements and path bindings, so its tests
            // belong to the jsdom project.
            'packages/genui/__tests__/**',
            // dialog focus/outside-click tests require a DOM environment.
            'packages/primitives/dialog/__tests__/dialog-runtime.spec.ts',
            'packages/primitives/dialog/__tests__/dialog-interaction.spec.ts',
            // FormField and DropdownMenu runtime tests require DOM globals.
            'packages/primitives/form-field/__tests__/form-field.runtime.spec.ts',
            'packages/primitives/dropdown-menu/__tests__/dropdown-menu.runtime.spec.ts',
            // Popover and Toast runtime tests require DOM globals.
            'packages/primitives/popover/__tests__/popover.runtime.spec.ts',
            'packages/primitives/toast/__tests__/toast.runtime.spec.ts',
            // Independently loaded Web Component entries require DOM globals.
            'packages/primitives/accordion/__tests__/accordion-runtime.spec.ts',
            'packages/primitives/tabs/__tests__/tabs-runtime.spec.ts',
            'packages/primitives/checkbox/__tests__/checkbox-runtime.spec.ts',
            'packages/primitives/switch/__tests__/switch-runtime.spec.ts',
            'packages/primitives/__tests__/*-runtime.spec.ts',
            'packages/primitives/textarea/__tests__/textarea-runtime.spec.ts',
            'packages/advanced/chat/__tests__/chat-composer-runtime.spec.ts',
            // AI Headless V2 renderer adapters render real DOM.
            'packages/ai-react/__tests__/**',
            'packages/ai-vue/__tests__/**',
            'packages/ai-wc/__tests__/**',
          ],
        },
      },

      {
        extends: true,
        test: {
          name: 'unit-jsdom',
          environment: 'jsdom',
          include: [
            'packages/**/*.test.ts',
            'packages/**/*.spec.ts',
            'packages/**/*.test.tsx',
            'packages/**/*.spec.tsx',

            // The workbench shell's DOM contract (composer dock, BYOK guard).
            'examples/ai-workbench/__tests__/*.spec.ts',

            // Showcase page / route unit tests (requires build:examples deps).
            'examples/vue-showcase/src/**/*.test.ts',
            'examples/vue-showcase/src/**/*.spec.ts',
            'examples/vue-showcase/src/**/*.test.tsx',
            'examples/vue-showcase/src/**/*.spec.tsx',
          ],
          exclude: [
            ...configDefaults.exclude,
            '**/e2e/**',
            // Only run this test against an installed Zeus canary.
            canaryCapabilitiesTest,
          ],
        },
        plugins: [vue()],
        resolve: {
          conditions: ['import', 'module', 'browser', 'default'],
          alias: [
            // More specific patterns first.
            {
              find: /^@zeus-js\/zeus$/,
              replacement: zeusEsmPath,
            },
            {
              find: /^@zeus-js\/runtime-dom$/,
              replacement: runtimeDomEsmPath,
            },
            // React wrapper sub-paths for showcase tests (must come before base @zeus-web/* aliases).
            ...[
              '@zeus-web/alert',
              '@zeus-web/badge',
              '@zeus-web/button',
              '@zeus-web/checkbox',
              '@zeus-web/dialog',
              '@zeus-web/input',
              '@zeus-web/progress',
              '@zeus-web/select',
              '@zeus-web/switch',
              '@zeus-web/accordion',
              '@zeus-web/collapsible',
              '@zeus-web/tooltip',
              '@zeus-web/card',
              '@zeus-web/avatar',
              '@zeus-web/skeleton',
              '@zeus-web/separator',
              '@zeus-web/label',
              '@zeus-web/radio-group',
              '@zeus-web/tabs',
              '@zeus-web/textarea',
            ].flatMap(pkg => ({
              find: new RegExp(`^${pkg}/react$`),
              replacement: resolve(
                process.cwd(),
                `packages/primitives/${pkg.replace('@zeus-web/', '')}/dist/react/index.js`,
              ),
            })),
            // Icons and themes are in packages/* (not packages/primitives/*).
            {
              find: /^@zeus-web\/icons\/react$/,
              replacement: resolve(
                process.cwd(),
                'packages/icons/dist/react/index.js',
              ),
            },
            {
              find: /^@zeus-web\/themes\/react$/,
              replacement: resolve(
                process.cwd(),
                'packages/themes/dist/react/index.js',
              ),
            },
            // Vue wrapper sub-paths for showcase tests.
            ...[
              '@zeus-web/alert',
              '@zeus-web/badge',
              '@zeus-web/button',
              '@zeus-web/checkbox',
              '@zeus-web/dialog',
              '@zeus-web/input',
              '@zeus-web/progress',
              '@zeus-web/select',
              '@zeus-web/switch',
              '@zeus-web/accordion',
              '@zeus-web/collapsible',
              '@zeus-web/tooltip',
              '@zeus-web/card',
              '@zeus-web/avatar',
              '@zeus-web/skeleton',
              '@zeus-web/separator',
              '@zeus-web/label',
              '@zeus-web/radio-group',
              '@zeus-web/tabs',
              '@zeus-web/textarea',
            ].flatMap(pkg => ({
              find: new RegExp(`^${pkg}/vue$`),
              replacement: resolve(
                process.cwd(),
                `packages/primitives/${pkg.replace('@zeus-web/', '')}/dist/vue/index.js`,
              ),
            })),
            // Showcase demo pages import from @/components/ui/* which are synced registry files.
            {
              find: /^@\/components\/ui\/button$/,
              replacement: resolve(
                process.cwd(),
                'examples/react-showcase/src/components/ui/button.tsx',
              ),
            },
            {
              find: /^@\/components\/ui\/input$/,
              replacement: resolve(
                process.cwd(),
                'examples/react-showcase/src/components/ui/input.tsx',
              ),
            },
            {
              find: /^@\/lib\/cn$/,
              replacement: resolve(
                process.cwd(),
                'examples/react-showcase/src/lib/cn.ts',
              ),
            },
            // Vue showcase demo pages import from @/components/ui/*.
            {
              find: /^@\/components\/ui\/button\.vue$/,
              replacement: resolve(
                process.cwd(),
                'examples/vue-showcase/src/components/ui/button.vue',
              ),
            },
            {
              find: /^@\/components\/ui\/input\.vue$/,
              replacement: resolve(
                process.cwd(),
                'examples/vue-showcase/src/components/ui/input.vue',
              ),
            },
            {
              find: /^@\/lib\/cn$/,
              replacement: resolve(
                process.cwd(),
                'examples/vue-showcase/src/lib/cn.ts',
              ),
            },
            ...Object.entries(entries).map(([find, replacement]) => ({
              find,
              replacement,
            })),
          ],
        },
        ssr: {
          noExternal: ['@zeus-js/zeus', '@zeus-js/runtime-dom'],
          resolve: {
            externalConditions: ['import', 'module', 'browser', 'default'],
          },
        },
        server: {
          deps: {
            inline: ['@zeus-js/zeus', '@zeus-js/runtime-dom'],
          },
        },
      },

      {
        extends: true,
        oxc: {
          jsx: {
            runtime: 'automatic',
            importSource: 'react',
          },
        },
        test: {
          name: 'unit-react-showcase',
          environment: 'jsdom',
          setupFiles: [
            'examples/react-showcase/src/test.setup.ts',
            'scripts/config/setup-vitest.ts',
          ],
          include: [
            'examples/react-showcase/src/**/*.test.ts',
            'examples/react-showcase/src/**/*.spec.ts',
            'examples/react-showcase/src/**/*.test.tsx',
            'examples/react-showcase/src/**/*.spec.tsx',
          ],
        },
        resolve: {
          conditions: ['import', 'module', 'browser', 'default'],
          alias: [
            // React wrapper sub-paths for showcase tests (must come before base @zeus-web/* aliases).
            ...[
              '@zeus-web/alert',
              '@zeus-web/badge',
              '@zeus-web/button',
              '@zeus-web/checkbox',
              '@zeus-web/dialog',
              '@zeus-web/input',
              '@zeus-web/progress',
              '@zeus-web/select',
              '@zeus-web/switch',
              '@zeus-web/accordion',
              '@zeus-web/collapsible',
              '@zeus-web/tooltip',
              '@zeus-web/card',
              '@zeus-web/avatar',
              '@zeus-web/skeleton',
              '@zeus-web/separator',
              '@zeus-web/label',
              '@zeus-web/radio-group',
              '@zeus-web/tabs',
              '@zeus-web/textarea',
            ].flatMap(pkg => ({
              find: new RegExp(`^${pkg}/react$`),
              replacement: resolve(
                process.cwd(),
                `packages/primitives/${pkg.replace('@zeus-web/', '')}/dist/react/index.js`,
              ),
            })),
            {
              find: /^@zeus-web\/icons\/react$/,
              replacement: resolve(
                process.cwd(),
                'packages/icons/dist/react/index.js',
              ),
            },
            {
              find: /^@zeus-web\/themes\/react$/,
              replacement: resolve(
                process.cwd(),
                'packages/themes/dist/react/index.js',
              ),
            },
            {
              find: /^@\/components\/ui\/button$/,
              replacement: resolve(
                process.cwd(),
                'examples/react-showcase/src/components/ui/button.tsx',
              ),
            },
            {
              find: /^@\/components\/ui\/input$/,
              replacement: resolve(
                process.cwd(),
                'examples/react-showcase/src/components/ui/input.tsx',
              ),
            },
            {
              find: /^@\/lib\/cn$/,
              replacement: resolve(
                process.cwd(),
                'examples/react-showcase/src/lib/cn.ts',
              ),
            },
            ...Object.entries(entries).map(([find, replacement]) => ({
              find,
              replacement,
            })),
          ],
        },
      },

      {
        extends: true,
        test: {
          name: 'canary',
          environment: 'jsdom',
          include: [canaryCapabilitiesTest],
        },
        resolve: {
          conditions: ['import', 'module', 'browser', 'default'],
          alias: [
            {
              find: /^@zeus-js\/zeus$/,
              replacement: zeusEsmPath,
            },
            {
              find: /^@zeus-js\/runtime-dom$/,
              replacement: runtimeDomEsmPath,
            },
            ...Object.entries(entries).map(([find, replacement]) => ({
              find,
              replacement,
            })),
          ],
        },
        ssr: {
          noExternal: ['@zeus-js/zeus', '@zeus-js/runtime-dom'],
          resolve: {
            externalConditions: ['import', 'module', 'browser', 'default'],
          },
        },
        server: {
          deps: {
            inline: ['@zeus-js/zeus', '@zeus-js/runtime-dom'],
          },
        },
      },

      {
        extends: true,
        plugins: [advancedComponentsCompiler()],
        test: {
          name: 'data-grid-benchmark',
          environment: 'jsdom',
          include: ['packages/advanced/data-grid/benchmarks/**/*.bench.ts'],
          pool: 'forks',
          fileParallelism: false,
          testTimeout: 60_000,
        },
        resolve: {
          conditions: ['import', 'module', 'browser', 'default'],
          alias: createDataGridRuntimeAliases(),
        },
        ssr: {
          noExternal: ['@zeus-js/zeus', '@zeus-js/runtime-dom'],
          resolve: {
            externalConditions: ['import', 'module', 'browser', 'default'],
          },
        },
        server: {
          deps: {
            inline: ['@zeus-js/zeus', '@zeus-js/runtime-dom'],
          },
        },
      },

      {
        extends: true,
        plugins: [advancedComponentsCompiler(), nativeContractCompiler()],
        test: {
          name: 'e2e',
          environment: 'jsdom',
          include: ['e2e/**/*.spec.ts'],
          exclude: [
            'e2e/showcase/**',
            'e2e/ai-browser/**',
            'e2e/advanced/data-grid/framework-renderer-browser.spec.ts',
            'packages/zeus-compat/**',
          ],
        },
        resolve: {
          conditions: ['import', 'module', 'browser', 'default'],
          alias: createDataGridRuntimeAliases([
            // Framework wrapper sub-paths resolve to the built dist entries,
            // mirroring what an installed consumer imports. These must come
            // before the workspace base aliases.
            ...crossHostWrapperAliases(),
            {
              find: /^react$/,
              replacement: resolve(
                process.cwd(),
                'examples/vite-react/node_modules/react/index.js',
              ),
            },
            {
              find: /^react-dom\/client$/,
              replacement: resolve(
                process.cwd(),
                'examples/vite-react/node_modules/react-dom/client.js',
              ),
            },
          ]),
        },
        ssr: {
          noExternal: ['@zeus-js/zeus', '@zeus-js/runtime-dom'],
          resolve: {
            externalConditions: ['import', 'module', 'browser', 'default'],
          },
        },
        server: {
          deps: {
            inline: ['@zeus-js/zeus', '@zeus-js/runtime-dom'],
          },
        },
      },

      {
        extends: true,
        test: {
          name: 'data-grid-framework-browser-e2e',
          environment: 'node',
          include: [
            'e2e/advanced/data-grid/framework-renderer-browser.spec.ts',
          ],
          globalSetup: ['e2e/advanced/data-grid/framework-renderer/setup.ts'],
          testTimeout: 120_000,
          hookTimeout: 120_000,
          pool: 'forks',
          fileParallelism: false,
        },
      },

      {
        extends: true,
        test: {
          name: 'web-c-instance-benchmark',
          environment: 'node',
          include: ['scripts/benchmarks/web-c-instances/*.bench.ts'],
          globalSetup: ['scripts/benchmarks/web-c-instances/setup.ts'],
          testTimeout: 120_000,
          hookTimeout: 120_000,
          pool: 'forks',
          fileParallelism: false,
        },
      },

      {
        extends: true,
        test: {
          name: 'ai-browser-e2e',
          environment: 'node',
          include: ['e2e/ai-browser/*.spec.ts'],
          globalSetup: ['e2e/ai-browser/setup.ts'],
          testTimeout: 60_000,
          hookTimeout: 120_000,
          pool: 'forks',
          fileParallelism: false,
        },
      },

      {
        extends: true,
        test: {
          name: 'showcase-e2e',
          environment: 'node',
          include: ['e2e/showcase/*.spec.ts'],
          globalSetup: ['e2e/showcase/setup.ts'],
          testTimeout: 30_000,
          hookTimeout: 120_000,
          pool: 'forks',
        },
        resolve: {
          alias: [
            {
              find: /^@zeus-web\/example-showcase-shared$/,
              replacement: showcaseSharedPath,
            },
          ],
        },
      },
    ],
  },
})
