$ErrorActionPreference = 'Continue'

$RepoRoot = Split-Path -Parent $PSScriptRoot
$LogPath = Join-Path $RepoRoot '.auto-sync.log'
$LockFile = Join-Path $RepoRoot '.auto-sync.lock'

# Ensure Git and GitHub CLI are discoverable in non-interactive scheduled runs
$ExtraPaths = @(
    'C:\Program Files\GitHub CLI',
    'C:\Program Files\Git\cmd',
    'C:\Program Files\Git\bin'
)
foreach ($dir in $ExtraPaths) {
    if ((Test-Path $dir) -and ($env:PATH -notlike "*$dir*")) {
        $env:PATH = "$dir;$env:PATH"
    }
}

function Write-SyncLog {
    param(
        [string]$Level,
        [string]$Message
    )
    $ts = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
    $line = "[$ts] [$Level] $Message"
    Add-Content -Path $LogPath -Value $line -Encoding UTF8
    try {
        $lines = Get-Content -Path $LogPath -Encoding UTF8 -ErrorAction SilentlyContinue
        if ($lines -and $lines.Count -gt 200) {
            $lines | Select-Object -Last 200 | Set-Content -Path $LogPath -Encoding UTF8
        }
    } catch {
        # Ignore log rotation errors
    }
}

function Invoke-Git {
    param(
        [Parameter(ValueFromRemainingArguments = $true)]
        [string[]]$GitArgs
    )
    $output = & git -C $RepoRoot @GitArgs 2>&1 | Out-String
    return @{
        ExitCode = $LASTEXITCODE
        Output   = $output.Trim()
    }
}

$mutexCreated = $false
$mutex = New-Object System.Threading.Mutex($false, 'Local\DuoRunAutoSyncMutex', [ref]$mutexCreated)
$hasLock = $false

try {
    $hasLock = $mutex.WaitOne(0)
    if (-not $hasLock) {
        Write-SyncLog 'INFO' 'Skipped: another auto-sync instance is already running.'
        exit 0
    }

    Set-Content -Path $LockFile -Value $PID -Encoding ASCII -Force

    if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
        Write-SyncLog 'ERROR' 'git executable not found in PATH.'
        exit 1
    }

    if (-not (Test-Path (Join-Path $RepoRoot '.git'))) {
        Write-SyncLog 'ERROR' "Not a git repository: $RepoRoot"
        exit 1
    }

    # Skip if another git operation (index lock, merge, rebase) is in progress
    $gitBlockers = @(
        (Join-Path $RepoRoot '.git\index.lock'),
        (Join-Path $RepoRoot '.git\MERGE_HEAD'),
        (Join-Path $RepoRoot '.git\rebase-merge'),
        (Join-Path $RepoRoot '.git\rebase-apply')
    )
    foreach ($blocker in $gitBlockers) {
        if (Test-Path $blocker) {
            Write-SyncLog 'INFO' "Skipped: git operation in progress ($blocker)."
            exit 0
        }
    }

    $statusRes = Invoke-Git status --porcelain
    if ($statusRes.ExitCode -ne 0) {
        Write-SyncLog 'ERROR' "git status failed: $($statusRes.Output)"
        exit 1
    }

    if (-not [string]::IsNullOrWhiteSpace($statusRes.Output)) {
        $changedLines = $statusRes.Output -split "`r?`n" | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }
        $changedCount = ($changedLines | Measure-Object).Count

        $addRes = Invoke-Git add -A
        if ($addRes.ExitCode -ne 0) {
            Write-SyncLog 'ERROR' "git add failed: $($addRes.Output)"
            exit 1
        }

        $stagedRes = Invoke-Git diff --cached --name-only
        if (-not [string]::IsNullOrWhiteSpace($stagedRes.Output)) {
            $commitTime = Get-Date -Format 'yyyy-MM-dd HH:mm'
            $commitMsg = "auto: sync $changedCount file(s) ($commitTime)"
            $commitRes = Invoke-Git commit -m $commitMsg
            if ($commitRes.ExitCode -ne 0) {
                Write-SyncLog 'ERROR' "git commit failed: $($commitRes.Output)"
                exit 1
            }
            Write-SyncLog 'INFO' "Committed: $commitMsg"
        }
    }

    # Check if local branch has unpushed commits
    $aheadRes = Invoke-Git rev-list --count '@{u}..HEAD'
    $needPush = $false
    if ($aheadRes.ExitCode -ne 0) {
        $needPush = $true
    } else {
        $aheadCount = 0
        [void][int]::TryParse($aheadRes.Output, [ref]$aheadCount)
        if ($aheadCount -gt 0) {
            $needPush = $true
        }
    }

    if (-not $needPush) {
        Write-SyncLog 'INFO' 'No local changes or unpushed commits.'
        exit 0
    }

    $pushRes = Invoke-Git push origin main
    if ($pushRes.ExitCode -eq 0) {
        Write-SyncLog 'INFO' 'Pushed changes to origin/main.'
        exit 0
    }

    Write-SyncLog 'WARN' "Initial push failed, attempting pull --rebase --autostash: $($pushRes.Output)"
    $pullRes = Invoke-Git pull --rebase --autostash origin main
    if ($pullRes.ExitCode -ne 0) {
        if ((Test-Path (Join-Path $RepoRoot '.git\rebase-merge')) -or (Test-Path (Join-Path $RepoRoot '.git\rebase-apply'))) {
            [void](Invoke-Git rebase --abort)
        }
        Write-SyncLog 'ERROR' "git pull --rebase failed (aborted): $($pullRes.Output)"
        exit 1
    }

    $retryPushRes = Invoke-Git push origin main
    if ($retryPushRes.ExitCode -ne 0) {
        Write-SyncLog 'ERROR' "git push after rebase failed: $($retryPushRes.Output)"
        exit 1
    }

    Write-SyncLog 'INFO' 'Rebased and pushed changes to origin/main.'
    exit 0
}
finally {
    if (Test-Path $LockFile) {
        Remove-Item -Path $LockFile -Force -ErrorAction SilentlyContinue
    }
    if ($hasLock) {
        try {
            $mutex.ReleaseMutex()
        } catch {
            # Ignore release errors
        }
    }
    if ($mutex) {
        $mutex.Dispose()
    }
}
