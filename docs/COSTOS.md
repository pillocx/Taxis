# Costos, lanzamiento y ganancia por viaje

Estimaciones en pesos mexicanos (noviembre de 2026) para decidir precios y repartos. **Valida cada cifra con cotizaciones**: las tarifas de proveedores cambian y aquí van redondeadas.

## Supuestos

| Supuesto | Fase 1 | Fase 2 |
| --- | --- | --- |
| Taxis | 1,000 | 9,000 |
| Viajes por app por taxi al día | 5 | 5 |
| Viajes al mes | 150,000 | 1,350,000 |
| Tarifa promedio | $60 | $60 |
| Ventas de los choferes por app al mes | $9 millones | $81 millones |
| Pagos con tarjeta | 15 % | 15 % |

Si cambia el número de viajes, todo lo que es «por viaje» cambia en proporción.

## 1. Costo de lanzamiento (una vez, fase 1)

| Concepto | Costo |
| --- | --- |
| Cuenta de Google Play (US$25, pago único) | $500 |
| Dominio y servidor del primer mes | $2,500 |
| Revisión legal: términos, aviso de privacidad, contrato gremio–plataforma | $20,000 – $50,000 |
| Verificación automática de identidad de 1,000 choferes (opcional, ~$20–30 c/u) | $20,000 – $30,000 |
| Códigos de WhatsApp para el alta (≈1,000 choferes + 20,000 pasajeros) | $5,000 – $12,000 |
| Capacitación a choferes, propietarios y central | $20,000 – $40,000 |
| Piloto de 2–4 semanas con 30–50 unidades | $15,000 – $30,000 |
| Difusión a pasajeros (calcomanías en unidades, redes) | $30,000 – $100,000 |
| **Total** | **≈ $113,000 – $265,000** |

**Valor del desarrollo:** lo construido equivale a lo que una agencia en México cobra por un proyecto de 3–4 meses con 3 personas: **$450,000 – $900,000**. Es una referencia de mercado para que valores tu trabajo o negocies con el gremio, no un gasto adicional.

## 2. Costo de operación mensual de la plataforma

| Concepto | Fase 1 | Fase 2 |
| --- | --- | --- |
| Servidores, base de datos y respaldos | $1,500 – $3,000 | $25,000 – $60,000 |
| Mapas y búsqueda de direcciones (proveedor comercial) | $1,500 – $4,000 | $10,000 – $25,000 |
| Google Maps SDK en Android (mapas) | Sin costo* | Sin costo* |
| WhatsApp (altas nuevas y cambios de número) | $1,000 – $2,000 | $5,000 – $10,000 |
| Verificación de identidad de choferes nuevos | $1,000 – $2,000 | $5,000 – $10,000 |
| Mantenimiento y soporte técnico | $25,000 – $40,000 | $150,000 – $250,000 |
| **Total plataforma** | **≈ $30,000 – $51,000** | **≈ $195,000 – $355,000** |

\*Los mapas dinámicos del SDK de Android no tienen cargo hoy; confírmalo en tu cuenta de Google Cloud. Las rutas o búsquedas de Google sí se cobran; la app usa OpenStreetMap para eso.

La fase 2 incluye además una **migración única** de la arquitectura (Postgres, varias instancias, tiempo real): **$250,000 – $500,000**.

## 3. Costo para el gremio

La central la operan personas del gremio:

| Concepto | Mensual |
| --- | --- |
| 2–3 operadores por turno para alertas, altas y soporte | $25,000 – $45,000 por turno cubierto |
| Equipo de cómputo e Internet de la central | $2,000 |

Por taxi, el costo para el chofer es la comisión por viaje (abajo): con **$3 por viaje** y 5 viajes al día son **$450 al mes**, el 5 % de sus ventas por app.

## 4. Ganancia por viaje

La app ya permite configurar todo esto en **Central → Ajustes**: comisión en porcentaje y fija por viaje, y qué parte de la comisión es del gremio. El tablero muestra el reparto del día.

### Propuesta: $3 fijos por viaje, 60 % plataforma y 40 % gremio

Un viaje de $60:

| | Efectivo | Tarjeta |
| --- | --- | --- |
| Paga el pasajero | $60.00 | $60.00 |
| Mercado Pago (3.49 % + $4, más IVA) | — | −$7.07 |
| Comisión Cerca | −$3.00 | −$3.00 |
| **Le queda al chofer** | **$57.00** | **$49.93** |
| De la comisión: plataforma (tú) | $1.80 | $1.80 |
| De la comisión: gremio | $1.20 | $1.20 |

La tarjeta le cuesta al chofer unos $7 por viaje corto. Por eso conviene que el efectivo siga siendo la opción principal. En México no se debe cobrar un recargo al pasajero por pagar con tarjeta.

### Lo que se gana al mes

| | Fase 1 | Fase 2 |
| --- | --- | --- |
| Comisiones ($3 × viajes) | $450,000 | $4,050,000 |
| Gremio (40 %) | $180,000 | $1,620,000 |
| Plataforma (60 %) | $270,000 | $2,430,000 |
| Menos operación de la plataforma | −$30,000 a −$51,000 | −$195,000 a −$355,000 |
| **Utilidad de la plataforma** | **≈ $219,000 – $240,000** | **≈ $2,075,000 – $2,235,000** |

Si solo hubiera **2 viajes por taxi al día**, la fase 1 dejaría $180,000 en comisiones: $72,000 para el gremio y una utilidad de la plataforma de **$57,000 – $78,000**.

### Alternativa: cuota mensual por taxi

$300 al mes por taxi, sin comisión por viaje: $300,000 al mes en la fase 1, sin importar cuántos viajes haya. Es más fácil de explicar a los choferes, pero no crece con el uso. Para usarla, deja la comisión en 0 y cobra la cuota fuera de la app.

## 5. Identidad y rostro: qué motor contratar

Hoy la app ya hace: código por WhatsApp, selfie con la cámara en vivo (no desde la galería), INE, licencia y tarjetón, revisión por la central y selfie al iniciar cada jornada. Lo que falta es la **comparación automática** de la selfie contra la foto de la INE y la validación de la INE ante el INE. Proveedores que operan en México:

| Proveedor | Qué ofrece | Notas |
| --- | --- | --- |
| **Truora** | Validación de INE, comparación facial, prueba de vida, antecedentes | Pensado para plataformas de transporte en Latinoamérica |
| **MetaMap** | INE, prueba de vida, comparación facial | Flujo listo para integrar |
| **Incode** | Prueba de vida y comparación facial de alta precisión | Usado por bancos |
| **Nubarium** | Validación de INE y CURP contra fuentes oficiales | Precio por consulta bajo |

Calcula **$20–30 por chofer verificado**. Integrar uno lleva 1–2 semanas: se envía la selfie y la INE que la app ya guarda y se marca el resultado en la revisión de la central. Recomendación: **Truora** para choferes (incluye antecedentes) y solo WhatsApp para pasajeros.
