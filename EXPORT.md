# Sentinel AI — source snapshots (2026-12-05)

- bot-source: sentinel-meta-forex-20261203 at c03f0d093bc4674ac225b8cf364e56298e055f5b
- dashboard-source: sentinel-nexus-secure-v1 at ddf9577837c21a815cd2c34cfbaaa2606cf5e124

Both folders preserve their respective Git trees. They are separate snapshots, not a tested merged branch. The bot folder contains the isolated MetaQuotes Demo executor, research workers, migrations and legacy code. The dashboard folder contains the deployed V15.1 Nexus interface. This export does not configure, start or change any service. Runtime credentials, live database records, dependencies and redundant nested ZIP archives are not included. Do not execute legacy or live trading commands. Demo executor has not yet been verified submitting an MT5 order.
