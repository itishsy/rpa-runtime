param(
    [Parameter(Mandatory = $true)][string]$AppCode,
    [Parameter(Mandatory = $true)][string]$AppName,
    [string]$WorkPath = 'D:\seebon\rpa',
    [ValidateRange(1,65535)][int]$Port = 0
)

$ErrorActionPreference = 'Stop'
$config = Join-Path $WorkPath 'application.properties'
$properties = @{}
if (Test-Path -LiteralPath $config -PathType Leaf) {
    foreach ($line in Get-Content -LiteralPath $config -Encoding UTF8) {
        if ($line -match '^\s*(server\.port|rpa\.debug\.access-token)\s*[:=]\s*(.*?)\s*$') {
            $properties[$Matches[1]] = $Matches[2]
        }
    }
}
if (!$Port) {
    $Port = 9090
    if ($properties['server.port'] -match '^\d+$') { $Port = [int]$properties['server.port'] }
}
if ($Port -lt 1 -or $Port -gt 65535) { throw 'Invalid executor port.' }

Add-Type -AssemblyName System.Net.Http
$handler = New-Object System.Net.Http.HttpClientHandler
$handler.UseProxy = $false
$handler.AllowAutoRedirect = $false
$client = New-Object System.Net.Http.HttpClient($handler)
$client.Timeout = [TimeSpan]::FromSeconds(20)
$baseUrl = "http://127.0.0.1:$Port"

function Invoke-LocalCheck($Method, $Path, $Token) {
    $request = New-Object System.Net.Http.HttpRequestMessage($Method, ($baseUrl + $Path))
    try {
        if ($Token) {
            if ($Token -notmatch '^[\x21-\x7e]+$') { throw 'Invalid debug token format.' }
            $request.Headers.Add('X-RPA-Debug-Token', $Token)
        }
        $response = $client.SendAsync($request).GetAwaiter().GetResult()
        try {
            return @{ Status = [int]$response.StatusCode; Body = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult() }
        } finally { $response.Dispose() }
    } finally { $request.Dispose() }
}

function Get-FailureCategory([string]$Text) {
    switch -Regex ($Text) {
        'SQLITE|no such column|no such table' { return 'SQLite schema/database error' }
        'JDBC|Communications link failure' { return 'Database connection error' }
        '401|403' { return 'Possible upstream authentication or permission error' }
        'NullPointerException' { return 'Executor null reference' }
        default { return 'Executor returned a business error; inspect executor logs at the time below' }
    }
}

try {
    Write-Host "Time: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss zzz')"
    Write-Host "Executor: $baseUrl"
    Write-Host "Log: $(Join-Path $WorkPath 'logs\robot.log')"
    $status = Invoke-LocalCheck ([Net.Http.HttpMethod]::Get) '/api/robot/start/status' ''
    Write-Host "Status endpoint: HTTP $($status.Status)"
    if ($status.Status -ne 200) { exit 2 }

    $token = $properties['rpa.debug.access-token']
    if (!$token) { $token = $env:RPA_DEBUG_ACCESS_TOKEN }
    Write-Host "Debug token configured: $([bool]$token)"
    $query = 'appCode=' + [Uri]::EscapeDataString($AppCode) + '&appName=' + [Uri]::EscapeDataString($AppName)
    $result = Invoke-LocalCheck ([Net.Http.HttpMethod]::Post) ('/api/robot/task/listAllTask?' + $query) $token
    Write-Host "Account endpoint: HTTP $($result.Status)"
    if ($result.Status -in 401,403) { Write-Host 'Executor rejected the debug token or request permission.'; exit 3 }
    if ($result.Status -ne 200) { Write-Host (Get-FailureCategory $result.Body); exit 4 }
    try { $data = ConvertFrom-Json -InputObject $result.Body } catch { Write-Host 'Account endpoint returned non-JSON.'; exit 4 }
    if ($null -ne $data -and $null -ne $data.code -and [string]$data.code -ne '200') {
        Write-Host (Get-FailureCategory $result.Body)
        exit 4
    }
    if ($result.Body.TrimStart().StartsWith('[')) {
        $rows = $data
    } elseif ($null -ne $data -and $data.PSObject.Properties['data'] -and $data.data -is [array]) {
        $rows = $data.data
    } else {
        Write-Host 'Account endpoint returned an unexpected JSON shape.'
        exit 4
    }
    $count = if ($null -eq $rows) { 0 } else { @($rows).Count }
    Write-Host "Account lookup succeeded. Rows: $count"
    exit 0
} catch {
    Write-Host "Local check failed: $($_.Exception.GetType().Name). Check the executor process and local port."
    exit 5
} finally { $client.Dispose(); $handler.Dispose() }
