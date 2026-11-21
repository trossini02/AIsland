# AIsland one-command installer for Windows.
#
# Paste this into PowerShell (no admin needed):
#
#   irm https://raw.githubusercontent.com/trossini02/AIsland/main/install.ps1 | iex
#
# It asks GitHub for the latest AIsland release, downloads its installer (AIsland-Setup-<version>.exe) to your
# Downloads folder, and starts it. Nothing else is changed on your computer.
#
# For developers, to run from source instead (needs Node.js 22.12 or newer, and git):
#
#   git clone https://github.com/trossini02/AIsland.git; cd AIsland; npm ci; npm run dev

& {
  $ErrorActionPreference = 'Stop'
  $repo = 'trossini02/AIsland'
  $releasesPage = "https://github.com/$repo/releases"

  function Say([string]$text, [string]$color = 'Gray') { Write-Host $text -ForegroundColor $color }

  Say ''
  Say 'AIsland installer' 'Cyan'
  Say 'Looking for the latest release on GitHub...'

  # Older Windows PowerShell may default to TLS 1.0, which GitHub refuses.
  try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }

  try {
    $release = Invoke-RestMethod -Uri "https://api.github.com/repos/$repo/releases/latest" `
      -Headers @{ 'User-Agent' = 'AIsland-installer'; 'Accept' = 'application/vnd.github+json' } -UseBasicParsing
  } catch {
    $status = $null
    try { $status = [int]$_.Exception.Response.StatusCode } catch { }
    if ($status -eq 404) {
      Say 'There is no AIsland release to download yet.' 'Yellow'
      Say "Check $releasesPage later, or build it from source (see the README)."
    } elseif ($status -eq 403) {
      Say 'GitHub is limiting requests from this network right now. Please try again in an hour,' 'Yellow'
      Say "or download the installer by hand from $releasesPage"
    } else {
      Say "Couldn't reach GitHub: $($_.Exception.Message)" 'Yellow'
      Say "Check your internet connection, or download the installer by hand from $releasesPage"
    }
    return
  }

  $asset = $release.assets | Where-Object { $_.name -like 'AIsland-Setup-*.exe' } | Select-Object -First 1
  if (-not $asset) {
    Say "The latest release ($($release.tag_name)) has no Windows installer attached yet." 'Yellow'
    Say "Check $releasesPage for another way to get it."
    return
  }

  $downloads = Join-Path $env:USERPROFILE 'Downloads'
  if (-not (Test-Path $downloads)) { $downloads = $env:TEMP }
  $file = Join-Path $downloads $asset.name
  $sizeMb = [math]::Round($asset.size / 1MB)

  Say "Downloading $($asset.name) ($sizeMb MB) from release $($release.tag_name)..."
  try {
    $old = $ProgressPreference
    $ProgressPreference = 'SilentlyContinue'      # the progress bar makes Invoke-WebRequest many times slower
    Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $file -UseBasicParsing
    $ProgressPreference = $old
  } catch {
    Say "The download failed: $($_.Exception.Message)" 'Red'
    Say "You can download it by hand from $releasesPage"
    return
  }

  if ((Get-Item $file).Length -ne $asset.size) {
    Say 'The download is incomplete. Please run the command again.' 'Red'
    Remove-Item $file -Force -ErrorAction SilentlyContinue
    return
  }

  Say "Saved to $file" 'Green'
  Say ''
  Say 'Starting the installer. The installer is not signed yet, so Windows may show a blue'
  Say 'SmartScreen window: press "More info", then "Run anyway".'
  Start-Process -FilePath $file
  Say ''
  Say 'When it has finished, open AIsland from the Start menu. Enjoy the island!' 'Cyan'
}
