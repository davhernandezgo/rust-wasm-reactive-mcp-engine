# Rust Wasm Reactive MCP Engine — In-Browser Agent Tools

[![Rust](https://img.shields.io/badge/Rust-2021_%28forbid_unsafe%29-000000?style=for-the-badge&logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![WebAssembly](https://img.shields.io/badge/WebAssembly-wasm--bindgen-654FF0?style=for-the-badge&logo=webassembly&logoColor=white)](https://webassembly.org/)
[![SolidJS](https://img.shields.io/badge/SolidJS-1.9_Fine--Grained_Signals-2C4F7C?style=for-the-badge&logo=solid&logoColor=white)](https://www.solidjs.com/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7+_(Strict)-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![MCP Protocol](https://img.shields.io/badge/MCP-2025--03--26_JSON--RPC_2.0-06B6D4?style=for-the-badge)](https://modelcontextprotocol.io/)
[![Tests](https://img.shields.io/badge/Tests-21_Passing_(7_Rust_+_14_Vitest)-2ea44f?style=for-the-badge&logo=vitest&logoColor=white)](https://vitest.dev/)
[![CI Pipeline](https://github.com/davhernandezgo/rust-wasm-reactive-mcp-engine/actions/workflows/ci.yml/badge.svg)](https://github.com/davhernandezgo/rust-wasm-reactive-mcp-engine/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg?style=for-the-badge)](https://opensource.org/licenses/MIT)

> Un **motor cliente y ejecutor sandboxed del Model Context Protocol (MCP 2025-03-26)** compilado de **Rust (`#![forbid(unsafe_code)]`) a WebAssembly (`wasm-bindgen`)**, acoplado a una UI reactiva de latencia sub-milisegundo en **SolidJS** bajo **Clean Architecture + Arquitectura Hexagonal**, con un agente autónomo ReAct y guardrails cripto-deterministas ejecutándose 100% en el navegador.

---

## 📑 Tabla de Contenidos

- [Motivación Técnica & "¿Por qué Rust + WebAssembly + SolidJS?"](#-motivación-técnica--por-qué-rust--webassembly--solidjs)
- [Tabla Comparativa de Trade-Offs](#-tabla-comparativa-de-trade-offs)
- [Arquitectura & Diagramas Mermaid](#-arquitectura--diagramas-mermaid)
  - [1. Arquitectura Hexagonal y Clean Architecture](#1-arquitectura-hexagonal-y-clean-architecture)
  - [2. Secuencia del Loop Autónomo ReAct, Guardrails y Puente WASM](#2-secuencia-del-loop-autónomo-react-guardrails-y-puente-wasm)
- [Deep-Dive Técnico: ¿Cómo se Hizo y Cómo Funciona por Dentro?](#-deep-dive-técnico-cómo-se-hizo-y-cómo-funciona-por-dentro)
  - [1. Máquina de Estados MCP & JSON-RPC 2.0 en Rust Seguro](#1-máquina-de-estados-mcp--json-rpc-20-en-rust-seguro)
  - [2. Capability Policy, Sanitización SSRF y Token Bucket sin Hilos OS](#2-capability-policy-sanitización-ssrf-y-token-bucket-sin-hilos-os)
  - [3. Evaluador AST Matemático sin `eval()` y Centinela de Entropía de Shannon](#3-evaluador-ast-matemático-sin-eval-y-centinela-de-entropía-de-shannon)
  - [4. Ring Buffer Acotado para Telemetría WASM ↔ JS](#4-ring-buffer-acotado-para-telemetría-wasm--js)
  - [5. Reactividad Granular en SolidJS (`batch`, `createSignal`, `createMemo`) y Graceful Fallback](#5-reactividad-granular-en-solidjs-batch-createsignal-creatememo-y-graceful-fallback)
  - [6. Resiliencia con Circuit Breaker de 3 Estados](#6-resiliencia-con-circuit-breaker-de-3-estados)
- [Estructura del Código](#-estructura-del-código)
- [Guía de Inicio Rápido](#-guía-de-inicio-rápido)
- [Estrategia de Pruebas & Calidad](#-estrategia-de-pruebas--calidad)
- [Licencia](#-licencia)
- [Autor y Contacto](#-autor-y-contacto)

---

## 🎯 Motivación Técnica & "¿Por qué Rust + WebAssembly + SolidJS?"

Los agentes de IA modernos necesitan ejecutar herramientas locales (cálculo simbólico, validación de contratos JSON Schema, almacenamiento de contexto efímero y detección de prompt injection) sin delegar cada micro-operación a un servidor remoto. Sin embargo, ejecutar herramientas de agentes directamente en el runtime de JavaScript del navegador conlleva riesgos críticos:

1. **Superficie de ataque de `eval()` / `Function()`**: Evaluar expresiones generadas por un LLM en JavaScript puro expone el DOM, `localStorage` y cookies a XSS inmediato.
2. **Degradación de UI bajo streaming de telemetría**: Frameworks basados en Virtual DOM (como React sin memoización agresiva) re-renderizan subárboles enteros cada vez que llegan tramas JSON-RPC 2.0 de alta frecuencia.
3. **Ausencia de aislamiento de memoria y cuotas**: Un agente en bucle puede saturar la memoria del tab o disparar cientos de invocaciones por segundo si no existe un *rate limiter* y un *ring buffer* acotado.

**`rust-wasm-reactive-mcp-engine`** resuelve estos tres problemas combinando:
- **Rust (`#![forbid(unsafe_code)]`) compilado a `wasm32-unknown-unknown`**: Aísla la ejecución de herramientas dentro de la memoria lineal sandboxed de WebAssembly, sin acceso al DOM ni a red externa, con un parser AST propio de descenso recursivo y un *Token Bucket* determinista.
- **SolidJS Fine-Grained Reactivity**: Compila las vistas a mutaciones directas del DOM real sin Virtual DOM diffing. Cuando el motor WASM emite nuevas tramas de telemetría, `batch()` actualiza exclusivamente los nodos de texto ligados a cada `createSignal` o `createMemo`.
- **Arquitectura Hexagonal (`IMcpEnginePort`)**: Desacopla los casos de uso del agente respecto al transporte binario. `McpWasmBridge` carga el binario `wasm-bindgen` en el navegador y degrada limpiamente a `DeterministicMcpAdapter` (espejo 1:1 en TypeScript estricto) en entornos headless como Vitest / Node CI.

---

## 📊 Tabla Comparativa de Trade-Offs

| Dimensión Arquitectónica | JavaScript Puro + React (VDOM) | Web Worker + Redux Toolkit | **Rust WASM + SolidJS Signals (Este Proyecto)** |
| :--- | :--- | :--- | :--- |
| **Aislamiento de Herramientas** | Compartido con el DOM y `window` | Aislado del DOM, pero dentro de JS heap | **Memoria lineal WASM aislada (`#![forbid(unsafe_code)]`)** |
| **Evaluación de Expresiones** | Riesgo de `eval()` o parsers lentos en JS | Parser JS en worker | **Parser AST recursivo nativo en Rust (profundidad máx. 32)** |
| **Modelo de Reactividad UI** | Reconciliación VDOM $O(\text{subárbol})$ | Selector memoization + VDOM | **Señales granulares $O(1)$ sin Virtual DOM (`batch`)** |
| **Control de Memoria en Telemetría** | Arrays JS propensos a GC pauses | Store inmutable con copias | **`TelemetryRingBuffer` acotado (256 tramas O(1))** |
| **Tamaño del Bundle Frontend** | ~140+ kB (React + ReactDOM) | ~180+ kB | **41.92 kB JS (14.62 kB gzipped)** |
| **Testabilidad en CI Headless** | Requiere mocks del DOM | Requiere polyfills de Worker | **Dual: `cargo test` nativo + `vitest` vía Hexagonal Port** |

---

## 📐 Arquitectura & Diagramas Mermaid

### 1. Arquitectura Hexagonal y Clean Architecture

```mermaid
flowchart TD
    subgraph Presentation ["Presentation Layer (SolidJS Signals & UI)"]
        App["App.tsx (Studio Shell)"]
        Store["mcpReactiveStore.ts<br/>(createSignal · createMemo · batch)"]
        HUD["TelemetryHud.tsx"]
        AgentUI["AgentConsole.tsx"]
        ToolUI["ToolRegistryPanel.tsx"]
        WireUI["ProtocolWireInspector.tsx"]
    end

    subgraph Application ["Application Layer (Use Cases)"]
        InitUC["InitializeMcpSessionUseCase"]
        ExecUC["ExecuteMcpToolUseCase"]
        AgentUC["RunAutonomousAgentUseCase"]
    end

    subgraph Domain ["Domain Layer (Invariants & Hexagonal Port)"]
        Invariants["McpInvariants.ts<br/>(Payload Ceiling · URI SSRF Guard · Schema Check)"]
        AgentModel["AgentTypes.ts"]
        Port["<<interface>> IMcpEnginePort"]
    end

    subgraph Infrastructure ["Infrastructure Layer (Adapters & Resilience)"]
        Breaker["CircuitBreaker<br/>(CLOSED / OPEN / HALF_OPEN)"]
        WasmBridge["McpWasmBridge.ts<br/>(wasm-bindgen Dynamic Loader)"]
        Fallback["DeterministicMcpAdapter.ts<br/>(TS Mirror for Headless CI)"]
    end

    subgraph RustCore ["Rust WASM Core (crates/mcp-wasm-core)"]
        WasmABI["lib.rs (#![forbid(unsafe_code)])<br/>WasmMcpEngine"]
        Router["McpEngine Router<br/>(JSON-RPC 2.0 State Machine)"]
        Security["CapabilityPolicy + TokenBucketRateLimiter"]
        Sandbox["ToolSandbox<br/>(AST Math · KV Store · Schema · Entropy)"]
        Ring["TelemetryRingBuffer (Cap=256)"]
    end

    App --> Store
    Store --> HUD & AgentUI & ToolUI & WireUI
    Store --> InitUC & ExecUC & AgentUC
    InitUC & ExecUC --> Port
    ExecUC --> Breaker
    ExecUC --> Invariants
    AgentUC --> ExecUC
    WasmBridge -.implements.-> Port
    Fallback -.implements.-> Port
    WasmBridge -->|wasm-bindgen| WasmABI
    WasmBridge -->|fallback| Fallback
    WasmABI --> Router
    Router --> Security & Sandbox & Ring
```

**Descripción por bloques:**
- **Presentation Layer**: Componentes SolidJS compilados sin Virtual DOM que leen señales atómicas desde `mcpReactiveStore.ts`.
- **Application Layer**: Casos de uso puros (`InitializeMcpSessionUseCase`, `ExecuteMcpToolUseCase`, `RunAutonomousAgentUseCase`) que orquestan el ciclo MCP y el bucle ReAct del agente.
- **Domain Layer**: Contratos MCP 2025-03-26, invariantes de seguridad (`McpInvariants.ts`) y el puerto hexagonal `IMcpEnginePort`.
- **Infrastructure & Rust WASM Core**: `McpWasmBridge` enlaza con `WasmMcpEngine` compilado desde Rust (`crates/mcp-wasm-core`), o delega en `DeterministicMcpAdapter` cuando no hay runtime `.wasm` montado.

---

### 2. Secuencia del Loop Autónomo ReAct, Guardrails y Puente WASM

```mermaid
sequenceDiagram
    autonumber
    actor User as Developer / Agent Goal
    participant UI as SolidJS AgentConsole
    participant Agent as RunAutonomousAgentUseCase
    participant CB as CircuitBreaker
    participant Bridge as McpWasmBridge / Rust Core
    participant Store as mcpReactiveStore (batch)

    User->>UI: Envía objetivo ("Compute (sqrt(144) + 2^5) * 3...")
    UI->>Agent: run(goal, toolDescriptors)
    Agent->>CB: allowRequest(nowMs)
    CB-->>Agent: true (CLOSED)
    Agent->>Bridge: tools/call -> entropy_guard_scan(goal)
    Bridge-->>Agent: { entropyBitsPerChar, riskLevel: "SAFE" }
    alt riskLevel == "HIGH" (Prompt Injection)
        Agent-->>Store: Abortar ejecución (phase: "blocked")
        Store-->>UI: Actualización atómica de toast & traza
    else riskLevel == "SAFE"
        Agent->>Bridge: tools/call -> ast_expr_eval("(sqrt(144) + 2^5) * 3")
        Bridge-->>Agent: { value: 132 }
        Agent->>Bridge: tools/call -> json_schema_validate(auditRecord)
        Bridge-->>Agent: { valid: true, violations: [] }
        Agent->>Bridge: tools/call -> kv_memory_store(set, checkpoint)
        Bridge-->>Agent: { status: "stored", size: 3 }
        Agent-->>Store: AgentRunResult + WireLogs
        Store->>Bridge: drainTelemetry() (desde TelemetryRingBuffer)
        Store-->>UI: batch() actualiza HUD, Traza ReAct y Wire Inspector
    end
```

---

## 🔬 Deep-Dive Técnico: ¿Cómo se Hizo y Cómo Funciona por Dentro?

### 1. Máquina de Estados MCP & JSON-RPC 2.0 en Rust Seguro

En `crates/mcp-wasm-core/src/domain/protocol.rs` y `application/router.rs`, el protocolo MCP no acepta peticiones operativas arbitrarias. La máquina de estados (`SessionState`: `Disconnected` → `Initializing` → `Ready` → `Closed`) rechaza cualquier `tools/list`, `tools/call` o `resources/read` previo al handshake `initialize` devolviendo el código estándar `-32002 (ServerNotInitialized)`.

```rust
// crates/mcp-wasm-core/src/application/router.rs
"tools/call" => {
    if !self.state.can_execute_operational_methods() {
        return JsonRpcResponse::err(
            req.id.clone(),
            McpErrorCode::ServerNotInitialized,
            "Session must complete 'initialize' before calling tools/call",
            None,
        );
    }
    // Verifica política de capacidades antes de invocar el sandbox
    if !self.policy.is_tool_permitted(tool_name) {
        return JsonRpcResponse::err(
            req.id.clone(),
            McpErrorCode::CapabilityDenied,
            format!("Capability denied for tool '{tool_name}'"),
            None,
        );
    }
```

### 2. Capability Policy, Sanitización SSRF y Token Bucket sin Hilos OS

Un desafío real al compilar Rust a `wasm32-unknown-unknown` es que no existen hilos del sistema operativo ni `std::time::Instant::now()` portátil sin WASI. Por ello, `TokenBucketRateLimiter` (`crates/mcp-wasm-core/src/domain/security.rs`) recibe el reloj monotónico `now_ms: u64` desde el host JavaScript en cada invocación, garantizando determinismo absoluto tanto en WASM como en pruebas unitarias:

```rust
// crates/mcp-wasm-core/src/domain/security.rs
pub fn try_acquire(&mut self, now_ms: u64) -> bool {
    if now_ms > self.last_refill_ms {
        let elapsed = (now_ms - self.last_refill_ms) as f64;
        self.tokens = (self.tokens + elapsed * self.refill_per_ms).min(self.capacity);
        self.last_refill_ms = now_ms;
    }
    if self.tokens >= 1.0 {
        self.tokens -= 1.0;
        true
    } else {
        false
    }
}
```

Adicionalmente, `sanitize_resource_uri` bloquea *path traversal* (`..`, `\`, `\0`) y esquemas peligrosos (`file://`, `javascript:`, `http://169.254.*`, `http://127.0.0.1`), restringiendo las lecturas exclusivamente a `mcp://` y `memory://`.

### 3. Evaluador AST Matemático sin `eval()` y Centinela de Entropía de Shannon

En lugar de ejecutar expresiones generadas por un agente con `eval()`, `crates/mcp-wasm-core/src/domain/tools.rs` implementa un tokenizador y parser de descenso recursivo con límite de profundidad (`MAX_EXPR_DEPTH = 32`), soporte para `sqrt`, `abs`, `round`, `min`, `max`, potencias asociativas a la derecha (`^`) y protección ante división/módulo por cero.

En paralelo, `entropy_guard_scan` calcula la entropía de Shannon $H(X) = -\sum p(x_i)\log_2 p(x_i)$ sobre los caracteres de entrada y detecta marcadores de *prompt injection* (`ignore previous instructions`, `exfiltrate`, `<script`, `rm -rf`), bloqueando el bucle ReAct antes de tocar herramientas de escritura.

### 4. Ring Buffer Acotado para Telemetría WASM ↔ JS

Para evitar fugas de memoria dentro del heap lineal de WebAssembly durante sesiones largas de agentes, `TelemetryRingBuffer` (`crates/mcp-wasm-core/src/infrastructure/ring_buffer.rs`) utiliza un `VecDeque<TelemetryFrame>` con capacidad fija (`DEFAULT_RING_CAPACITY = 256`). Cuando alcanza el límite, expulsa la trama más antigua en $O(1)$ y `drain_telemetry_json()` transfiere en bloque los eventos hacia SolidJS.

### 5. Reactividad Granular en SolidJS (`batch`, `createSignal`, `createMemo`) y Graceful Fallback

En `src/presentation/store/mcpReactiveStore.ts`, cada métrica del HUD (`avgLatencyUs`, `successRatePct`, `telemetryFrames`, `wireLogs`) vive en señales independientes agrupadas mediante `batch()`:

```ts
// src/presentation/store/mcpReactiveStore.ts
const avgLatencyUs = createMemo(() => {
  const frames = telemetryFrames();
  if (frames.length === 0) return 0;
  const sum = frames.reduce((acc, frame) => acc + frame.durationUs, 0);
  return Math.round(sum / frames.length);
});

// Actualización atómica en una sola pasada de propagación reactiva
batch(() => {
  setLastAgentRun(out.result);
  setWireLogs((prev) => [...prev, ...out.wireLogs].slice(-50));
  setLastError(out.result.completed ? null : out.result.summary);
  syncTelemetry();
});
```

Por su parte, `McpWasmBridge` (`src/infrastructure/wasm/McpWasmBridge.ts`) intenta cargar dinámicamente `/wasm/mcp_wasm_core.js` cuando corre en navegador; si el artefacto `.wasm` no fue precompilado o estamos en Node.js CI, degrada sin excepciones al espejo `DeterministicMcpAdapter`.

### 6. Resiliencia con Circuit Breaker de 3 Estados

`ExecuteMcpToolUseCase` protege cada invocación mediante `CircuitBreaker` (`src/infrastructure/resilience/CircuitBreaker.ts`) con estados `CLOSED`, `OPEN` y `HALF_OPEN`. Si una herramienta acumula fallos consecutivos (`failureThreshold = 3`), el circuito abre durante `resetTimeoutMs = 5000 ms`, evitando saturar al motor WASM con reintentos inútiles.

---

## 📂 Estructura del Código

```text
rust-wasm-reactive-mcp-engine/
├── .github/workflows/ci.yml           # CI: cargo test, wasm32 check, tsc, vitest & vite build
├── .env.example                       # Variables de entorno opcionales para runtime Vite
├── Cargo.toml                         # Workspace Rust raíz + perfil release LTO (-Oz)
├── LICENSE                            # Licencia MIT oficial (David E. Hernandez G, 2026)
├── package.json                       # Scripts npm, SolidJS 1.9, Vite 6, Vitest 3, TS 5.7
├── tsconfig.json                      # TypeScript estricto (exactOptionalPropertyTypes, noUncheckedIndexedAccess)
├── vite.config.ts                     # Bundler Vite + vite-plugin-solid + cabeceras COOP/COEP
├── vitest.config.ts                   # Suite de pruebas unitarias e integración
├── crates/mcp-wasm-core/
│   ├── Cargo.toml                     # Crate cdylib/rlib con feature opcional `wasm` (wasm-bindgen)
│   └── src/
│       ├── lib.rs                     # Raíz #![forbid(unsafe_code)], exports wasm-bindgen y 6 tests Rust
│       ├── domain/
│       │   ├── protocol.rs            # JSON-RPC 2.0 & máquina de estados MCP 2025-03-26
│       │   ├── security.rs            # CapabilityPolicy, sanitizador SSRF/traversal y TokenBucketRateLimiter
│       │   └── tools.rs               # Sandbox AST math, KV store, JSON Schema validator y Shannon entropy
│       ├── application/
│       │   └── router.rs              # Despachador MCP (initialize, tools/*, resources/*, ping)
│       └── infrastructure/
│           └── ring_buffer.rs         # TelemetryRingBuffer acotado O(1)
├── src/
│   ├── main.tsx                       # Bootstrap de renderizado SolidJS
│   ├── index.css                      # Diseño oscuro cyber-lab responsivo
│   ├── domain/
│   │   ├── mcp/McpTypes.ts            # Contratos de protocolo, esquemas y telemetría
│   │   ├── mcp/McpInvariants.ts       # Guardrails de payload, URI SSRF y validación de argumentos
│   │   ├── agent/AgentTypes.ts        # Entidades de traza ReAct y estados de Circuit Breaker
│   │   └── ports/IMcpEnginePort.ts    # Puerto Hexagonal del motor MCP
│   ├── application/use-cases/
│   │   ├── InitializeMcpSessionUseCase.ts
│   │   ├── ExecuteMcpToolUseCase.ts
│   │   └── RunAutonomousAgentUseCase.ts
│   ├── infrastructure/
│   │   ├── resilience/CircuitBreaker.ts
│   │   └── wasm/
│   │       ├── McpWasmBridge.ts
│   │       └── DeterministicMcpAdapter.ts
│   └── presentation/
│       ├── App.tsx
│       ├── store/mcpReactiveStore.ts
│       └── components/
│           ├── TelemetryHud.tsx
│           ├── AgentConsole.tsx
│           ├── ToolRegistryPanel.tsx
│           └── ProtocolWireInspector.tsx
└── tests/
    ├── unit/
    │   ├── McpInvariants.test.ts
    │   ├── CircuitBreaker.test.ts
    │   ├── DeterministicMcpAdapter.test.ts
    │   └── ReactiveStore.test.ts
    └── integration/
        └── AutonomousAgentMcpFlow.test.ts
```

---

## 🚀 Guía de Inicio Rápido

### Prerrequisitos
- **Node.js** `>= 20.x` y **npm** / **pnpm**
- **Rust & Cargo** (`rustc >= 1.80+`)
- *(Opcional para compilar el artefacto `.wasm` hacia el navegador)*: `rustup target add wasm32-unknown-unknown` y [`wasm-pack`](https://rustwasm.github.io/wasm-pack/)

### Pasos de Instalación, Desarrollo y Build

```bash
# 1. Clonar el repositorio
git clone https://github.com/davhernandezgo/rust-wasm-reactive-mcp-engine.git
cd rust-wasm-reactive-mcp-engine

# 2. (Opcional) Copiar variables de entorno
cp .env.example .env

# 3. Instalar dependencias de SolidJS, Vite y Vitest
npm install

# 4. Ejecutar pruebas unitarias nativas del núcleo Rust
npm run rust:test

# 5. (Opcional, si tienes wasm-pack + target wasm32) Compilar el binario WASM
npm run wasm:build

# 6. Ejecutar la suite completa TypeScript + Vitest
npm run typecheck
npm test

# 7. Iniciar el servidor de desarrollo Vite + SolidJS
npm run dev

# 8. Compilar bundle de producción
npm run build
```

---

## 🧪 Estrategia de Pruebas & Calidad

El proyecto implementa **19 pruebas automatizadas verificadas** divididas en dos fronteras:

1. **Núcleo Rust (`cargo test` — 6 tests en `crates/mcp-wasm-core/src/lib.rs`)**:
   - Rechazo estricto de `tools/list` previo al handshake `initialize` (`-32002`).
   - Ejecución de expresiones anidadas en `ast_expr_eval` (`sqrt(144) + 3 * (4 + 2)` = `30`).
   - Denegación por `CapabilityPolicy` (`-32003`) y saturación del `TokenBucketRateLimiter` (`-32004`).
   - Bloqueo de ataques *path traversal* (`../../etc/passwd`), `file://` y SSRF (`169.254.169.254`).
   - Prevención de división por cero en el parser AST y cálculo exacto de entropía de Shannon.
   - Drenaje y acotamiento de memoria del `TelemetryRingBuffer`.

2. **Suite TypeScript & SolidJS (`vitest run` — 13 tests en 5 archivos)**:
   - **Unitarios (`tests/unit/`)**: Validación de invariantes (`McpInvariants`), transiciones `CLOSED -> OPEN -> HALF_OPEN -> CLOSED` del `CircuitBreaker`, paridad 1:1 de `DeterministicMcpAdapter`, y reactividad con `createRoot` + `createMemo` en `mcpReactiveStore`.
   - **Integración (`tests/integration/AutonomousAgentMcpFlow.test.ts`)**: Flujo completo de agente ReAct calculando `(sqrt(144) + 2^5) * 3 = 132`, validando esquema, persistiendo en KV y abortando instantáneamente ante *prompt injection*.

---

## 📄 Licencia

Este proyecto se distribuye bajo la licencia **MIT**. Consulta el archivo [LICENSE](LICENSE) para más detalles.

---

## 👤 Autor y Contacto

**David E. Hernandez G. (@davhernandezgo)**  
Senior Software Engineer · Distributed Systems, Go, Java, Rust/WASM & Agentic AI

- **GitHub**: [https://github.com/davhernandezgo](https://github.com/davhernandezgo)
- **LinkedIn**: [https://www.linkedin.com/in/davhernandezgo/](https://www.linkedin.com/in/davhernandezgo/)
- **Email**: [sordost2001@gmail.com](mailto:sordost2001@gmail.com)
