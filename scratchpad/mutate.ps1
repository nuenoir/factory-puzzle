# Mutation testing. CLAUDE.md: "a green suite is not a correct suite."
#
# Each mutation breaks one specific behaviour on purpose. The suite MUST go red
# for every one. A mutation that survives means nothing is actually testing that
# behaviour, however many assertions appear to cover it.
#
# Two hard-won rules are baked in:
#
#   * Files are read and written with [System.IO.File]::ReadAllText/WriteAllText
#     and UTF-8. Get-Content/Set-Content round-trips corrupt every section sign
#     and em-dash in the source, and no test catches it because comments do not
#     run.
#   * Every run gets an external timeout. A mutation can produce a synchronous
#     infinite loop, which a vitest timeout cannot interrupt because the event
#     loop never yields. Ask me how I know.
#
# Usage:  pwsh -File scratchpad/mutate.ps1

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$utf8 = New-Object System.Text.UTF8Encoding $false
$timeoutSeconds = 240

<#
  Recovery for a run that was killed before it could put a file back.

  Each mutation is restored in a `finally`, which covers an error or a Ctrl-C —
  but not the process being killed outright, and a long run gets killed by
  something eventually. When that happens a deliberate defect is left sitting in
  the working tree, looking exactly like ordinary uncommitted work. It happened:
  `merger: 3` was left as `merger: 0` in packages/sim/src/types.ts, which is a
  cost table, so nothing failed to compile and nothing looked wrong.

  So the original content goes to disk *before* the file is touched, and is
  replayed on the next run. Written and read with the .NET APIs rather than
  Get-Content/Set-Content, because the content is source and holds section signs
  and em-dashes that a PowerShell round-trip corrupts.
#>
$sentinel = Join-Path $PSScriptRoot '.mutation-in-progress.json'
if (Test-Path $sentinel) {
  $saved = [System.IO.File]::ReadAllText($sentinel) | ConvertFrom-Json
  [System.IO.File]::WriteAllText($saved.path, $saved.original, $utf8)
  Remove-Item $sentinel -Force
  Write-Host ("Recovered {0} from an interrupted run." -f $saved.file) -ForegroundColor Yellow
  Write-Host ''
}

# Each mutation: the file, a literal to find, what to replace it with, and the
# behaviour it is meant to destroy.
$mutations = @(
  @{
    file = 'packages/gen/src/chemistry.ts'
    from = 'if ((l & r) === 0) masks.add(l | r)'
    to   = 'masks.add(l | r)'
    kills = 'fan-out proof: lets two arms share one source'
  },
  @{
    file = 'packages/gen/src/chemistry.ts'
    from = 'return masksFor(level.target.type, new Set()).size > 0'
    to   = 'return true'
    kills = 'fan-out proof: never finds anything infeasible'
  },
  @{
    file = 'packages/gen/src/chemistry.ts'
    from = 'if (chain.has(type)) return masks'
    to   = 'if (chain.size >= 2) return masks'
    kills = 'fan-out proof: depth-bounds the enumeration, so a deep route is missed'
  },
  @{
    file = 'packages/gen/src/chemistry.ts'
    from = "const assemblers = level.available.includes('assembler') ? (level.recipes.assembler ?? []) : []`n`n  /** Source-index bitmasks"
    to   = "const assemblers: never[] = []`n`n  /** Source-index bitmasks"
    kills = 'fan-out proof: ignores assembler recipes entirely'
  },
  @{
    file = 'packages/gen/src/validator.ts'
    from = "const reason = outcome.plansTried === 0 ? 'no_plan_within_depth' : 'no_placement_found'"
    to   = "const reason = 'no_placement_found' as const"
    kills = 'splitting the two stage-C bounds apart'
  },
  @{
    file = 'packages/gen/src/validator.ts'
    from = "if (!level.available.includes('splitter') && !deliverableWithoutFanout(level)) {"
    to   = 'if (false) {'
    kills = 'stage-B fan-out rejection firing at all'
  },
  @{
    file = 'packages/gen/src/batch.ts'
    from = "  'insufficient_fanout',`n])"
    to   = '])'
    kills = 'labelling the new proven code as proven'
  },
  @{
    file = 'packages/gen/src/solver.ts'
    from = 'const plans = enumeratePlans(level, limits)'
    to   = 'const plans = enumeratePlans(level)'
    kills = 'threading the plan caps into the search that reports them'
  },
  @{
    file = 'packages/gen/src/solver.ts'
    from = 'for (let retry = 0; retry < Math.max(1, retries); retry += 1) {'
    to   = 'for (let retry = 0; retry < 1; retry += 1) {'
    kills = 'retrying the wiring at all'
  },
  @{
    file = 'packages/gen/src/solver.ts'
    from = 'Math.max(1, retries)'
    to   = 'retries'
    kills = 'guarding against a retry count of zero'
  },
  @{
    file = 'packages/gen/src/solver.ts'
    from = 'const result = attempt(level, plan, random, limits.routeRetries, samples)'
    to   = 'const result = attempt(level, plan, random, 1, samples)'
    kills = 'honouring the configured retry count'
  },
  # Not mutated: `if (wired.stage === 'ports') break`. The planner never asks for
  # a port a building lacks (planner.test.ts holds it to that), so the branch
  # never runs and removing it changes nothing any test could see.
  @{
    file = 'packages/gen/src/solver.ts'
    from = 'const samples = i % 2 === 0 ? 1 : limits.placementSamples'
    to   = 'const samples = 1'
    kills = 'sampling for elbow room at all'
  },
  @{
    file = 'packages/gen/src/solver.ts'
    from = 'const wanted = Math.max(1, samples)'
    to   = 'const wanted = samples'
    kills = 'guarding against a sample count of zero'
  },
  @{
    file = 'packages/gen/src/solver.ts'
    from = 'elbowRoom(cell, level.grid, taken) > elbowRoom(best, level.grid, taken) ? cell : best'
    to   = 'best'
    kills = 'actually preferring the roomier of the sampled cells'
  },
  @{
    file = 'packages/gen/src/solver.ts'
    from = 'if (!taken.has(`${n.x},${n.y}`)) free += 1'
    to   = 'free += 1'
    kills = 'counting only the neighbours a belt could really use'
  },
  @{
    file = 'packages/gen/src/generator.ts'
    from = 'if (options.alternativeRoutes && chance(0.55)) {'
    to   = 'if (false) {'
    kills = 'offering a second route to the target at all'
  },
  @{
    file = 'packages/gen/src/generator.ts'
    from = 'assembler.push({ in: [base, base], out: deepest })'
    to   = 'press[deepest] = output'
    kills = 'keeping the target behind a fan-out (this IS the rejected design)'
  },
  @{
    file = 'packages/gen/src/generator.ts'
    from = 'assembler.push({ in: [deepest, deepest], out: output })'
    to   = ''
    kills = 'adding the same-type pair as an alternative to a two-arm recipe'
  },
  @{
    file = 'packages/gen/src/generator.ts'
    from = 'press[secondSourceType] = deepest'
    to   = 'press[secondSourceType] = freshType()'
    kills = 'converging the second chain on the same item'
  },
  @{
    file = 'packages/gen/src/generator.ts'
    from = 'const alreadyHave = (a: ItemType, b: ItemType) =>'
    to   = 'const alreadyHave = (_a: ItemType, _b: ItemType) => false && '
    kills = 'refusing to emit a duplicate recipe rules-spec 3 rejects at load'
  },
  @{
    file = 'packages/sim/src/types.ts'
    from = '  merger: 3,'
    to   = '  merger: 0,'
    kills = 'a merger costing something, which is why it can never be par'
  },
  @{
    file = 'app/editor.ts'
    from = "return isFixture && tool !== 'conveyor'"
    to   = 'return isFixture'
    kills = 'letting a belt drag reach a sink (THIS is the four-in-five bug)'
  },
  @{
    file = 'app/trace.ts'
    from = 'if (!Number.isFinite(tick) || tick < 1) continue'
    to   = ''
    kills = 'ignoring delivery ticks that cannot have happened'
  },
  @{
    file = 'app/trace.ts'
    from = 'Math.floor(((tick - 1) / totalTicks) * width)'
    to   = 'Math.floor((tick / totalTicks) * width)'
    kills = 'placing 1-based ticks in the right segment'
  },
  @{
    file = 'app/run.ts'
    from = "  if (facts.delivered >= facts.target) return 'won'`n  if (facts.tickCount >= facts.maxTicks) return 'timeout'"
    to   = "  if (facts.tickCount >= facts.maxTicks) return 'timeout'`n  if (facts.delivered >= facts.target) return 'won'"
    kills = 'checking the win before the tick limit, per rules-spec 10'
  },
  # The section-5 canonical form. Each of these is a different way of getting
  # "materially different" wrong, which is the project's headline claim.
  @{
    file = 'packages/gen/src/planner.ts'
    from = 'const types = [...new Set(plan.nodes.map((n) => n.item))]'
    to   = 'const types: string[] = []'
    kills = 'renaming item types at all, so mirror-image plans count twice'
  },
  @{
    file = 'packages/gen/src/planner.ts'
    from = 'if (best === null || form < best) best = form'
    to   = 'if (best === null) best = form'
    kills = 'taking the *smallest* form, so the canonical choice is arbitrary'
  },
  @{
    file = 'packages/gen/src/planner.ts'
    from = '      const identity = planIdentity(plan)'
    to   = '      const identity = canonicalPlan(plan)'
    kills = 'keeping mirror plans in the search even though they are one idea'
  },
  # The coach and the tutorial both answer "is this wired up?", and both would
  # look fine while quietly reading adjacency instead of the section-4 facing
  # rule. That is the exact bug they exist to explain, so it is the exact
  # mutation worth proving they catch.
  @{
    file = 'app/coach.ts'
    from = "    if (n.x === to.x && n.y === to.y) return to.inPorts.includes(opposite(d))`n  }`n  return false`n}`n`n/** Anything adjacent"
    to   = "    if (n.x === to.x && n.y === to.y) return true`n  }`n  return false`n}`n`n/** Anything adjacent"
    kills = 'the coach checking that the far building faces back'
  },
  @{
    file = 'app/coach.ts'
    from = '  if (cannotMakeTarget) {'
    to   = '  if (false) {'
    kills = 'noticing a tidily wired board that cannot make the target at all'
  },
  # The four-in-five shape, second time around. Asking "is ANY source idle?"
  # instead of "is nothing being drawn at all?" called 74 winning pool boards
  # broken and masked the sink lesson on 50 of them, and every hand-built world
  # in coach.test.ts agreed it was fine because every one of them has one source.
  @{
    file = 'app/coach.ts'
    from = '  if (idleSources.length > 0 && idleSources.length === sources.length) {'
    to   = '  if (idleSources.length > 0) {'
    kills = 'leaving a spare source alone on a two-source level (THIS is the 74-level bug)'
  },
  # Same shape a third time: a machine whose inputs are alternatives rather than
  # requirements. rules-spec section 14 case 12 is *named* "merger starvation".
  @{
    file = 'app/coach.ts'
    from = "    return b.type === 'merger' ? unfed.length === b.inPorts.length : true"
    to   = '    return true'
    kills = 'letting half a merger be a waste of money rather than a fault'
  },
  @{
    file = 'app/editor.ts'
    from = "  if (tool === 'delete' || available.includes(tool)) return tool"
    to   = '  return tool'
    kills = 'dropping a tool the level being switched to does not offer'
  },
  # The coach ran out of things to say the moment the player did what it asked.
  @{
    file = 'app/coach.ts'
    from = "    if (assembled) queue.push(...assembled.in)`n    else if (pressed) queue.push(pressed[0] as ItemType)"
    to   = '    return null'
    kills = 'following the chain past the target to the machine actually missing'
  },
  # Accessibility, now that the components can actually be rendered in a test.
  @{
    file = 'app/App.tsx'
    from = "      accessibilityRole=`"button`"`n      style={({ pressed }) => ["
    to   = '      style={({ pressed }) => ['
    kills = 'giving the buttons a role, without which Space activates nothing'
  },
  @{
    file = 'app/components/Palette.tsx'
    from = '      accessibilitySelected={selected}'
    to   = '      accessibilitySelected={false}'
    kills = 'telling anyone not looking at the border which tool is in hand'
  },
  # "Everything is connected" over a line with a hole in it: every other rung
  # checks one end or the other, so nothing noticed the middle.
  @{
    file = 'app/coach.ts'
    from = '  const deadEnd = built.find((b) => drains(snapshot, b).length === 0)'
    to   = '  const deadEnd = undefined'
    kills = 'noticing a building whose output arrives nowhere (14 of 29 gapped boards)'
  },
  @{
    file = 'app/coach.ts'
    from = "  const orphan = built.find((b) => b.type === 'conveyor' && feeds(snapshot, b).length === 0)"
    to   = '  const orphan = undefined'
    kills = 'noticing a belt with nothing feeding it'
  },
  @{
    file = 'app/coach.ts'
    from = '    const suppliers = level.sources.filter((s) => reachableFrom(level, s.emits).has(a)).length'
    to   = '    const suppliers = 1'
    kills = 'checking whether a splitter is actually entailed before advising one'
  },
  @{
    file = 'app/coach.ts'
    from = "  if (status === 'timeout' && !cannotMakeTarget) {"
    to   = "  if (status === 'timeout') {"
    kills = 'letting the board-shape rungs explain a timeout they can explain better'
  },
  @{
    file = 'app/tutorial.ts'
    from = "    text: 'Choose BELT and run one from the press into the sink."
    to   = "    text: 'Now run one from the press into the sink."
    kills = 'naming the tool in a step that places something'
  },
  @{
    file = 'app/tutorial.ts'
    from = '    if (n.x === to.x && n.y === to.y) return to.inPorts.includes(opposite(d))'
    to   = '    if (n.x === to.x && n.y === to.y) return true'
    kills = 'the tutorial accepting a belt that is merely beside the sink'
  },
  @{
    file = 'app/tutorial.ts'
    from = '  return steps.find((step) => !step.done(board)) ?? null'
    to   = '  return steps.find((step) => step.done(board)) ?? null'
    kills = 'showing the earliest step still outstanding'
  },
  @{
    file = 'app/tutorial.ts'
    from = "    done: ({ status }) => status === 'won',"
    to   = "    done: () => true,"
    kills = 'ending the tutorial on a win rather than on a full-looking board'
  },
  @{
    file = 'app/motion.ts'
    from = '      if (b.type === ''splitter'' || b.type === ''merger'') transfer(b, path, left)'
    to   = ''
    kills = 'following an item through a splitter on the tick it arrives'
  },
  @{
    file = 'app/motion.ts'
    from = '      if (settle(slot).left > phase) return false'
    to   = ''
    kills = 'keeping a jam still: a slot must really have emptied in time'
  },
  @{
    file = 'app/motion.ts'
    from = '    if (!after.has(entry)) return true'
    to   = '    return true'
    kills = 'following the merger input the engine actually took'
  },
  @{
    file = 'app/motion.ts'
    from = '    return !claimed.has(slot)'
    to   = '    return true'
    kills = 'letting only one of a merger''s two inputs through per tick'
  },
  @{
    file = 'app/motion.ts'
    from = 'return reach(path, left, true)'
    to   = 'return reach(path, left, false)'
    kills = 'showing a machine eat what it pulled on the same tick'
  },
  @{
    file = 'app/history.ts'
    from = 'existing.cost === result.cost && existing.ticks <= result.ticks'
    to   = 'existing.cost === result.cost'
    kills = 'breaking a tie on cost by ticks (§11)'
  },
  @{
    file = 'app/history.ts'
    from = 'existing !== undefined && existing.levelId === result.levelId'
    to   = 'existing !== undefined'
    kills = 'refusing to compare costs across two different levels'
  },
  @{
    file = 'app/history.ts'
    from = 'Object.values(loadHistory(store).results).reduce(record, history)'
    to   = 'history'
    kills = 'keeping a day banked by another tab'
  },
  @{
    file = 'app/share.ts'
    from = '  if (sheet === null) return {'
    to   = '  if (true) return {'
    kills = 'opening the share menu on a phone, which has no clipboard to copy to'
  },
  @{
    file = 'app/share.ts'
    from = 'last === null || last.text !== card'
    to   = 'last === null'
    kills = 'offering Share again once the card has changed'
  },
  @{
    file = 'app/trace.ts'
    from = "      totalTicks < width`n"
    to   = "      false`n"
    kills = 'ending a short run on its winning delivery'
  }
)

# The suite has to pass before anything is broken on purpose. If it is already
# red, every mutation reports itself as killed and the count means nothing: a
# recorded 46/46 turned out to include at least a dozen that survive.
$baseline = Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', 'npx vitest run --reporter=dot' `
  -WorkingDirectory $root -NoNewWindow -PassThru `
  -RedirectStandardOutput (Join-Path $env:TEMP 'mutate-baseline.out') `
  -RedirectStandardError  (Join-Path $env:TEMP 'mutate-baseline.err')
# Reading the handle now is what keeps ExitCode available after the exit.
$null = $baseline.Handle
if (-not $baseline.WaitForExit($timeoutSeconds * 1000)) {
  $baseline.Kill($true)
  Write-Host 'The unmutated suite timed out, so no mutation result would mean anything.' -ForegroundColor Red
  exit 1
}
if ($baseline.ExitCode -ne 0) {
  Write-Host 'The unmutated suite is already failing. Fix that first.' -ForegroundColor Red
  exit 1
}

$survivors = @()
$index = 0

foreach ($m in $mutations) {
  $index += 1
  $path = Join-Path $root $m.file
  $original = [System.IO.File]::ReadAllText($path)

  # Match against LF regardless of what is on disk. Several `from` strings span
  # more than one line, and git hands these files back with CRLF after any
  # checkout — so a mutation that had been killing fine would silently stop
  # applying, and report itself as a survivor for a reason that has nothing to
  # do with the test suite. The file is restored verbatim from `$original`
  # afterwards, so normalising here changes nothing on disk.
  $text = $original.Replace("`r`n", "`n")

  if (-not $text.Contains($m.from)) {
    Write-Host ("[{0}/{1}] SKIP  target text not found in {2}" -f $index, $mutations.Count, $m.file) -ForegroundColor Yellow
    Write-Host ("        looking for: {0}" -f $m.from) -ForegroundColor DarkGray
    $survivors += "$($m.kills) (mutation did not apply)"
    continue
  }

  # On disk before the source is touched, so a kill mid-run is recoverable.
  $record = @{ path = $path; file = $m.file; original = $original } | ConvertTo-Json
  [System.IO.File]::WriteAllText($sentinel, $record, $utf8)
  [System.IO.File]::WriteAllText($path, $text.Replace($m.from, $m.to), $utf8)
  try {
    # npx is a .cmd shim on Windows, which Start-Process cannot launch directly.
    $proc = Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', 'npx vitest run --reporter=dot' `
      -WorkingDirectory $root -NoNewWindow -PassThru `
      -RedirectStandardOutput (Join-Path $env:TEMP "mutate-$index.out") `
      -RedirectStandardError  (Join-Path $env:TEMP "mutate-$index.err")
    # Without this, ExitCode can read as null, and null is not 0: a false kill.
    $null = $proc.Handle

    if (-not $proc.WaitForExit($timeoutSeconds * 1000)) {
      $proc.Kill($true)
      # A hang is a kill: the mutation changed behaviour so drastically the
      # suite could not finish, which is still the suite noticing.
      Write-Host ("[{0}/{1}] KILLED (hung) {2}" -f $index, $mutations.Count, $m.kills) -ForegroundColor Green
      continue
    }

    if ($proc.ExitCode -eq 0) {
      Write-Host ("[{0}/{1}] SURVIVED     {2}" -f $index, $mutations.Count, $m.kills) -ForegroundColor Red
      $survivors += $m.kills
    } else {
      Write-Host ("[{0}/{1}] killed       {2}" -f $index, $mutations.Count, $m.kills) -ForegroundColor Green
    }
  } finally {
    # Restore before anything else can go wrong, always.
    [System.IO.File]::WriteAllText($path, $original, $utf8)
    Remove-Item $sentinel -Force -ErrorAction SilentlyContinue
  }
}

Write-Host ''
if ($survivors.Count -eq 0) {
  Write-Host ("All {0} mutations killed." -f $mutations.Count) -ForegroundColor Green
} else {
  Write-Host ("{0} of {1} mutations SURVIVED:" -f $survivors.Count, $mutations.Count) -ForegroundColor Red
  $survivors | ForEach-Object { Write-Host "  - $_" -ForegroundColor Red }
  exit 1
}
