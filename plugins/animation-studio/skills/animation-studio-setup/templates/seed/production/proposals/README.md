# Proposals

Agents put proposed changes to owner-controlled files here, for example a revised
`providers.yaml` or `production.yaml`, and file `scripts/studio request config providers|production
--file proposals/<file> --reason "..."`. When the owner approves, the tooling installs the exact
proposed file (and refuses if either file changed in between).
