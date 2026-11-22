# Read-only REA readiness checks. No MCP setup is applied.
param([ValidateSet('codex','hermes','cursor','vscode')][string]$Client='codex', [string]$Version='6.9.0')
$ErrorActionPreference='Stop'
node --version
npm --version
Write-Host 'Checking local REA client readiness...'
npx -y "rea-agents@$Version" doctor --client $Client --json
Write-Host 'Dry-run setup (no modification):'
npx -y "rea-agents@$Version" setup --client $Client --dry-run --json
