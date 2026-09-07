import { addPropertyControls, ControlType } from "framer"
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react"
import { motion, AnimatePresence } from "framer-motion"

/**
 * @framerSupportedLayoutWidth any
 * @framerSupportedLayoutHeight any
 * @framerIntrinsicWidth 420
 * @framerIntrinsicHeight 720
 * @framerDisableUnlink
 */

const MARBLE_COLORS = ["#FF4757", "#2ED573", "#1E90FF", "#FFA502", "#A55EEA"]
const MARBLE_NAMES = ["Ruby", "Jade", "Sapphire", "Amber", "Violet"]
const LANE_COUNT = 5

type SegmentKind =
    | "start"
    | "straight"
    | "drop"
    | "zigzag"
    | "funnel"
    | "spinner"
    | "bumper"
    | "split"
    | "leap"
    | "crossover"
    | "chokepoint"
    | "finish"

type Difficulty = "beginner" | "intermediate" | "advanced"

type CircleObstacle = {
    kind: "circle"
    cx: number
    cy: number
    r: number
}

type LineObstacle = {
    kind: "line"
    x1: number
    y1: number
    x2: number
    y2: number
    thickness: number
    role?: "floor" | "wall" | "divider"
}

type BlockObstacle = {
    kind: "block"
    x: number
    y: number
    w: number
    h: number
}

type SpinnerObstacle = {
    kind: "spinner"
    cx: number
    cy: number
    armLength: number
    armWidth: number
    speed: number
    phase: number
}

type Obstacle = CircleObstacle | LineObstacle | BlockObstacle | SpinnerObstacle

type TrailChannel = {
    left: Array<{ x: number; y: number }>
    right: Array<{ x: number; y: number }>
}

type TrailProfile = {
    channels: TrailChannel[]
}

type TrailState = {
    centerX: number
    halfWidth: number
}

type CourseSegment = {
    id: string
    kind: SegmentKind
    height: number
    seed: number
    obstacles: Obstacle[]
    trailProfile?: TrailProfile
    exitState?: TrailState
}

type MarbleState = {
    id: number
    x: number
    y: number
    vx: number
    vy: number
    finished: boolean
    finishTime: number | null
    rank: number | null
}

type Phase = "betting" | "racing" | "finished"

const GRAVITY = 520
const AIR_DRAG = 0.992
const WALL_RESTITUTION = 0.62
const OBSTACLE_RESTITUTION = 0.45
const MARBLE_RESTITUTION = 0.85
const TRACK_PADDING = 6
const COLLISION_PASSES = 5
const MIN_SLIDE_VY = 90
const RESTING_IMPACT_THRESHOLD = 115
const TRAIL_WALL_THICK = 22
const TRAIL_HALF_WIDTH = 0.048
const CHOKE_HALF_WIDTH = 0.032
const WIND_LEFT = 0.2
const WIND_RIGHT = 0.8
const WIND_CENTER = 0.5

const TRAIL_BASE_COLOR = "#F2E8D8"

function mulberry32(seed: number) {
    return function () {
        let t = (seed += 0x6d2b79f5)
        t = Math.imul(t ^ (t >>> 15), t | 1)
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}

function pushTrailWall(
    obstacles: Obstacle[],
    x1: number,
    y1: number,
    x2: number,
    y2: number
) {
    const dx = x2 - x1
    const dy = y2 - y1
    if (Math.hypot(dx, dy) < 2) return
    obstacles.push({
        kind: "line",
        x1,
        y1,
        x2,
        y2,
        thickness: TRAIL_WALL_THICK,
        role: "wall",
    })
}

function emptyChannel(): TrailChannel {
    return { left: [], right: [] }
}

function emptyTrailProfile(): TrailProfile {
    return { channels: [] }
}

function appendChannelPoint(channel: TrailChannel, lx: number, rx: number, y: number) {
    if (channel.left.length > 0) {
        const prev = channel.left[channel.left.length - 1]
        if (Math.abs(prev.y - y) < 0.5 && Math.abs(prev.x - lx) < 0.5) return
    }
    channel.left.push({ x: lx, y })
    channel.right.push({ x: rx, y })
}

function addWindSection(
    obstacles: Obstacle[],
    channel: TrailChannel,
    width: number,
    y1: number,
    y2: number,
    centerStart: number,
    centerEnd: number,
    halfWidthStart: number,
    halfWidthEnd: number,
    steps = 10
) {
    const pts: Array<{ lx: number; rx: number; y: number }> = []
    for (let i = 0; i <= steps; i++) {
        const t = i / steps
        const y = y1 + t * (y2 - y1)
        const cx = width * (centerStart + t * (centerEnd - centerStart))
        const hw = width * (halfWidthStart + t * (halfWidthEnd - halfWidthStart))
        pts.push({ lx: cx - hw, rx: cx + hw, y })
    }

    if (channel.left.length > 0 && pts.length > 0) {
        const prevL = channel.left[channel.left.length - 1]
        const prevR = channel.right[channel.right.length - 1]
        const first = pts[0]
        first.lx = prevL.x
        first.rx = prevR.x
        first.y = prevL.y
    }

    const profileStart = channel.left.length > 0 ? 1 : 0
    for (let i = profileStart; i < pts.length; i++) {
        appendChannelPoint(channel, pts[i].lx, pts[i].rx, pts[i].y)
    }

    for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i]
        const b = pts[i + 1]
        pushTrailWall(obstacles, a.lx, a.y, b.lx, b.y)
        pushTrailWall(obstacles, a.rx, a.y, b.rx, b.y)
    }
}

function trailStateFromChannel(channel: TrailChannel, width: number): TrailState {
    if (channel.left.length === 0) {
        return { centerX: WIND_CENTER, halfWidth: TRAIL_HALF_WIDTH }
    }
    const lastL = channel.left[channel.left.length - 1]
    const lastR = channel.right[channel.right.length - 1]
    return {
        centerX: (lastL.x + lastR.x) / 2 / width,
        halfWidth: (lastR.x - lastL.x) / 2 / width,
    }
}

function pushTrailDivider(
    obstacles: Obstacle[],
    x1: number,
    y1: number,
    x2: number,
    y2: number
) {
    pushTrailWall(obstacles, x1, y1, x2, y2)
    obstacles[obstacles.length - 1].role = "divider"
}

function buildWindingTrail(
    obstacles: Obstacle[],
    trailProfile: TrailProfile,
    width: number,
    height: number,
    entry: TrailState,
    exitCenterX: number,
    chokeHalfWidth = CHOKE_HALF_WIDTH
) {
    const ch = trailProfile.channels[0] ?? emptyChannel()
    if (!trailProfile.channels[0]) trailProfile.channels.push(ch)

    const { centerX, halfWidth } = entry
    const h4 = height / 4
    const midA = centerX + (exitCenterX - centerX) * 0.33
    const midB = centerX + (exitCenterX - centerX) * 0.66

    addWindSection(obstacles, ch, width, 0, h4, centerX, midA, halfWidth, TRAIL_HALF_WIDTH, 8)
    addWindSection(
        obstacles,
        ch,
        width,
        h4,
        h4 * 2,
        midA,
        midB,
        TRAIL_HALF_WIDTH,
        chokeHalfWidth,
        8
    )
    addWindSection(
        obstacles,
        ch,
        width,
        h4 * 2,
        h4 * 3,
        midB,
        exitCenterX,
        chokeHalfWidth,
        TRAIL_HALF_WIDTH,
        8
    )
    addWindSection(
        obstacles,
        ch,
        width,
        h4 * 3,
        height,
        exitCenterX,
        exitCenterX,
        TRAIL_HALF_WIDTH,
        TRAIL_HALF_WIDTH,
        6
    )
}

function sealTrailEnds(obstacles: Obstacle[], mainChannel: TrailChannel) {
    if (mainChannel.left.length < 2) return
    const topL = mainChannel.left[0]
    const topR = mainChannel.right[0]
    const botL = mainChannel.left[mainChannel.left.length - 1]
    const botR = mainChannel.right[mainChannel.right.length - 1]
    const overlap = 18
    pushTrailWall(obstacles, topL.x, topL.y, topL.x, topL.y - overlap)
    pushTrailWall(obstacles, topR.x, topR.y, topR.x, topR.y - overlap)
    pushTrailWall(obstacles, botL.x, botL.y, botL.x, botL.y + overlap)
    pushTrailWall(obstacles, botR.x, botR.y, botR.x, botR.y + overlap)
}

function generateSegmentObstacles(
    kind: SegmentKind,
    height: number,
    width: number,
    seed: number,
    entry: TrailState,
    exitCenterX: number
): { obstacles: Obstacle[]; trailProfile: TrailProfile; exitState: TrailState } {
    const rand = mulberry32(seed)
    const obstacles: Obstacle[] = []
    const trailProfile = emptyTrailProfile()
    const cx = width / 2

    switch (kind) {
        case "start": {
            const ch = emptyChannel()
            trailProfile.channels.push(ch)
            addWindSection(
                obstacles,
                ch,
                width,
                4,
                height - 6,
                WIND_CENTER,
                exitCenterX,
                TRAIL_HALF_WIDTH * 1.15,
                TRAIL_HALF_WIDTH,
                10
            )
            break
        }
        case "split": {
            const h3 = height / 3
            const ch = emptyChannel()
            trailProfile.channels.push(ch)
            addWindSection(
                obstacles,
                ch,
                width,
                0,
                h3,
                entry.centerX,
                entry.centerX,
                entry.halfWidth,
                TRAIL_HALF_WIDTH,
                6
            )
            const leftLane = emptyChannel()
            const rightLane = emptyChannel()
            trailProfile.channels.push(leftLane, rightLane)
            addWindSection(
                obstacles,
                leftLane,
                width,
                h3,
                h3 * 2,
                WIND_LEFT,
                WIND_LEFT,
                TRAIL_HALF_WIDTH,
                CHOKE_HALF_WIDTH,
                6
            )
            addWindSection(
                obstacles,
                rightLane,
                width,
                h3,
                h3 * 2,
                WIND_RIGHT,
                WIND_RIGHT,
                TRAIL_HALF_WIDTH,
                CHOKE_HALF_WIDTH,
                6
            )
            pushTrailDivider(obstacles, cx, h3, cx, h3 * 2)
            addWindSection(
                obstacles,
                ch,
                width,
                h3 * 2,
                height,
                entry.centerX,
                exitCenterX,
                TRAIL_HALF_WIDTH,
                TRAIL_HALF_WIDTH,
                8
            )
            break
        }
        case "chokepoint": {
            buildWindingTrail(
                obstacles,
                trailProfile,
                width,
                height,
                entry,
                exitCenterX,
                CHOKE_HALF_WIDTH * 0.82
            )
            break
        }
        case "finish": {
            buildWindingTrail(obstacles, trailProfile, width, height, entry, exitCenterX)
            const ch = trailProfile.channels[0]
            if (ch && ch.left.length >= 2) {
                const last = ch.left.length - 1
                const botL = ch.left[last]
                const botR = ch.right[last]
                const spread = width * 0.06
                ch.left[last] = { x: botL.x - spread, y: botL.y }
                ch.right[last] = { x: botR.x + spread, y: botR.y }
            }
            obstacles.push({ kind: "circle", cx: width * 0.38, cy: height * 0.9, r: 6 })
            obstacles.push({ kind: "circle", cx: width * 0.62, cy: height * 0.9, r: 6 })
            break
        }
        default: {
            buildWindingTrail(obstacles, trailProfile, width, height, entry, exitCenterX)
            if (kind === "bumper") {
                const pegCount = 4 + Math.floor(rand() * 3)
                for (let i = 0; i < pegCount; i++) {
                    obstacles.push({
                        kind: "circle",
                        cx: width * (0.24 + rand() * 0.52),
                        cy: height * (0.15 + rand() * 0.7),
                        r: 5 + rand() * 2,
                    })
                }
            }
            if (kind === "spinner") {
                obstacles.push({
                    kind: "spinner",
                    cx: cx,
                    cy: height / 2,
                    armLength: Math.min(width, height) * 0.16,
                    armWidth: 9,
                    speed: 2.2 + rand() * 1,
                    phase: rand() * Math.PI * 2,
                })
            }
            break
        }
    }

    const mainChannel = trailProfile.channels[0]
    sealTrailEnds(obstacles, mainChannel ?? emptyChannel())
    const exitState = mainChannel
        ? trailStateFromChannel(mainChannel, width)
        : { centerX: exitCenterX, halfWidth: TRAIL_HALF_WIDTH }

    return { obstacles, trailProfile, exitState: { centerX: exitCenterX, halfWidth: exitState.halfWidth } }
}

function generateCourse(
    segmentCount: number,
    seed: number,
    difficulty: Difficulty = "intermediate",
    trackWidth = 360
): CourseSegment[] {
    const rand = mulberry32(seed)

    const beginnerPool: SegmentKind[] = ["straight", "drop", "zigzag", "funnel"]
    const intermediatePool: SegmentKind[] = [
        "straight",
        "drop",
        "zigzag",
        "funnel",
        "bumper",
        "split",
    ]
    const advancedPool: SegmentKind[] = [
        "straight",
        "drop",
        "zigzag",
        "funnel",
        "spinner",
        "bumper",
        "split",
        "leap",
        "crossover",
    ]

    const pool =
        difficulty === "beginner"
            ? beginnerPool
            : difficulty === "advanced"
              ? advancedPool
              : intermediatePool

    const chokeEvery =
        difficulty === "beginner"
            ? Math.max(3, Math.floor(segmentCount / 2))
            : difficulty === "advanced"
              ? 2
              : Math.max(2, Math.floor(segmentCount / 4))

    const buildSegment = (
        id: string,
        kind: SegmentKind,
        height: number,
        segmentSeed: number,
        entry: TrailState,
        exitCenterX: number
    ): CourseSegment => {
        const { obstacles, trailProfile, exitState } = generateSegmentObstacles(
            kind,
            height,
            trackWidth,
            segmentSeed,
            entry,
            exitCenterX
        )
        return { id, kind, height, seed: segmentSeed, obstacles, trailProfile, exitState }
    }

    const startSeed = Math.floor(rand() * 1e9)
    let carryState: TrailState = { centerX: WIND_CENTER, halfWidth: TRAIL_HALF_WIDTH }
    let windToRight = true
    const startExit = WIND_LEFT
    const startSegment = buildSegment("start", "start", 150, startSeed, carryState, startExit)
    carryState = startSegment.exitState ?? { centerX: startExit, halfWidth: TRAIL_HALF_WIDTH }
    const segments: CourseSegment[] = [startSegment]

    const segmentHeight = (kind: SegmentKind, r: () => number) => {
        switch (kind) {
            case "straight":
                return 140 + Math.floor(r() * 80)
            case "drop":
                return 160 + Math.floor(r() * 60)
            case "zigzag":
                return 180 + Math.floor(r() * 100)
            case "funnel":
                return 160 + Math.floor(r() * 60)
            case "spinner":
                return 200 + Math.floor(r() * 80)
            case "bumper":
                return 170 + Math.floor(r() * 70)
            case "leap":
                return 190 + Math.floor(r() * 70)
            case "crossover":
                return 200 + Math.floor(r() * 80)
            case "chokepoint":
                return 220 + Math.floor(r() * 80)
            default:
                return 190 + Math.floor(r() * 90)
        }
    }

    const pickKind = (index: number, total: number): SegmentKind => {
        const progress = index / Math.max(1, total - 1)

        if (index === 0) {
            return rand() > 0.4 ? "drop" : "straight"
        }

        if (progress < 0.35) {
            const early: SegmentKind[] =
                difficulty === "beginner"
                    ? ["straight", "drop", "zigzag"]
                    : ["straight", "drop", "zigzag", "funnel"]
            return early[Math.floor(rand() * early.length)]
        }

        if (progress > 0.72 && difficulty !== "beginner") {
            const late: SegmentKind[] =
                difficulty === "advanced"
                    ? ["spinner", "leap", "crossover", "split", "bumper"]
                    : ["spinner", "split", "bumper", "funnel"]
            return late[Math.floor(rand() * late.length)]
        }

        return pool[Math.floor(rand() * pool.length)]
    }

    const pushSegment = (kind: SegmentKind, index: number) => {
        const segmentSeed = Math.floor(rand() * 1e9)
        const height = segmentHeight(kind, rand)
        const exitCenterX = windToRight ? WIND_RIGHT : WIND_LEFT
        const segment = buildSegment(`seg-${index}`, kind, height, segmentSeed, carryState, exitCenterX)
        carryState = segment.exitState ?? { centerX: exitCenterX, halfWidth: TRAIL_HALF_WIDTH }
        windToRight = !windToRight
        segments.push(segment)
    }

    let segIndex = 0
    for (let i = 0; i < segmentCount; i++) {
        if (i > 0 && i % chokeEvery === 0 && difficulty !== "beginner") {
            pushSegment("chokepoint", segIndex++)
        }
        pushSegment(pickKind(i, segmentCount), segIndex++)
    }

    const finishSeed = Math.floor(rand() * 1e9)
    const finishExit = windToRight ? WIND_RIGHT : WIND_LEFT
    segments.push(buildSegment("finish", "finish", 165, finishSeed, carryState, finishExit))

    return segments
}

function resolveCircleCollision(
    mx: number,
    my: number,
    mr: number,
    mvx: number,
    mvy: number,
    cx: number,
    cy: number,
    cr: number,
    restitution: number
): { x: number; y: number; vx: number; vy: number; hit: boolean } {
    const dx = mx - cx
    const dy = my - cy
    const dist = Math.hypot(dx, dy)
    const minDist = mr + cr

    if (dist >= minDist) {
        return { x: mx, y: my, vx: mvx, vy: mvy, hit: false }
    }

    const nx = dist === 0 ? 1 : dx / dist
    const ny = dist === 0 ? 0 : dy / dist
    const overlap = minDist - (dist || 0.001)
    const x = mx + nx * overlap
    const y = my + ny * overlap

    const dot = mvx * nx + mvy * ny
    const vx = mvx - (1 + restitution) * dot * nx
    const vy = mvy - (1 + restitution) * dot * ny

    return { x, y, vx, vy, hit: true }
}

function resolveSurfaceVelocity(
    mvx: number,
    mvy: number,
    nx: number,
    ny: number,
    restitution: number
): { vx: number; vy: number } {
    const vNormal = mvx * nx + mvy * ny
    if (vNormal >= 0) {
        return { vx: mvx, vy: mvy }
    }

    const impact = -vNormal
    if (impact < RESTING_IMPACT_THRESHOLD) {
        return {
            vx: mvx - vNormal * nx,
            vy: mvy - vNormal * ny,
        }
    }

    return {
        vx: mvx - (1 + restitution) * vNormal * nx,
        vy: mvy - (1 + restitution) * vNormal * ny,
    }
}

function resolveBlockCollision(
    mx: number,
    my: number,
    mr: number,
    mvx: number,
    mvy: number,
    block: BlockObstacle,
    restitution: number,
    dt: number
): { x: number; y: number; vx: number; vy: number; hit: boolean } {
    const { x: bx, y: by, w: bw, h: bh } = block

    const closestX = Math.max(bx, Math.min(mx, bx + bw))
    const closestY = Math.max(by, Math.min(my, by + bh))
    let dx = mx - closestX
    let dy = my - closestY
    const distSq = dx * dx + dy * dy

    if (distSq >= mr * mr) {
        return { x: mx, y: my, vx: mvx, vy: mvy, hit: false }
    }

    let nx: number
    let ny: number
    let overlap: number

    if (distSq === 0) {
        const toLeft = mx - bx
        const toRight = bx + bw - mx
        const toTop = my - by
        const toBottom = by + bh - my
        const minDist = Math.min(toLeft, toRight, toTop, toBottom)

        if (minDist === toLeft) {
            nx = -1
            ny = 0
            overlap = mr + toLeft
        } else if (minDist === toRight) {
            nx = 1
            ny = 0
            overlap = mr + toRight
        } else if (minDist === toTop) {
            nx = 0
            ny = -1
            overlap = mr + toTop
        } else {
            nx = 0
            ny = 1
            overlap = mr + toBottom
        }
    } else {
        const dist = Math.sqrt(distSq)
        nx = dx / dist
        ny = dy / dist
        overlap = mr - dist
    }

    const x = mx + nx * overlap
    const y = my + ny * overlap

    const onTop = ny < -0.55
    const onVertical = Math.abs(nx) > 0.55

    let vx: number
    let vy: number

    if (onTop) {
        vy = Math.max(mvy, MIN_SLIDE_VY * 0.55)
        const slideDir = mx < bx + bw / 2 ? -1 : 1
        vx = mvx + slideDir * GRAVITY * 0.4 * dt
    } else {
        const resolved = resolveSurfaceVelocity(mvx, mvy, nx, ny, restitution)
        vx = resolved.vx
        vy = resolved.vy

        if (onVertical && vy > 20) {
            vx += nx * GRAVITY * 0.18 * dt
            vy += GRAVITY * 0.45 * dt
            if (vy < MIN_SLIDE_VY * 0.4) {
                vy = MIN_SLIDE_VY * 0.4
            }
        }
    }

    return { x, y, vx, vy, hit: true }
}

function resolveLineCollision(
    mx: number,
    my: number,
    mr: number,
    mvx: number,
    mvy: number,
    line: LineObstacle,
    restitution: number,
    dt: number
): { x: number; y: number; vx: number; vy: number; hit: boolean } {
    const dx = line.x2 - line.x1
    const dy = line.y2 - line.y1
    const lenSq = dx * dx + dy * dy
    if (lenSq === 0) {
        return { x: mx, y: my, vx: mvx, vy: mvy, hit: false }
    }

    const lineLen = Math.sqrt(lenSq)
    let t = ((mx - line.x1) * dx + (my - line.y1) * dy) / lenSq
    t = Math.max(0, Math.min(1, t))

    const closestX = line.x1 + t * dx
    const closestY = line.y1 + t * dy
    const distX = mx - closestX
    const distY = my - closestY
    const dist = Math.hypot(distX, distY)
    const minDist = mr + line.thickness / 2

    if (dist >= minDist) {
        return { x: mx, y: my, vx: mvx, vy: mvy, hit: false }
    }

    let nx = distX / (dist || 0.001)
    let ny = distY / (dist || 0.001)
    if (dist === 0) {
        nx = -dy / lineLen
        ny = dx / lineLen
    }

    const overlap = minDist - (dist || 0.001)
    const x = mx + nx * overlap
    const y = my + ny * overlap

    let tx = dx / lineLen
    let ty = dy / lineLen
    if (ty < 0) {
        tx = -tx
        ty = -ty
    }

    const wallRestitution =
        line.role === "wall" || line.role === "divider" ? WALL_RESTITUTION : restitution
    const wallResolved = resolveSurfaceVelocity(mvx, mvy, nx, ny, wallRestitution)
    const vTangent = wallResolved.vx * tx + wallResolved.vy * ty
    let vx = vTangent * tx
    let vy = vTangent * ty

    if (ty > 0.12 && line.role !== "wall" && line.role !== "divider") {
        const slideAccel = GRAVITY * 0.6
        vx += tx * slideAccel * dt
        vy += ty * slideAccel * dt
        if (vy < MIN_SLIDE_VY * 0.35) {
            vy = MIN_SLIDE_VY * 0.35
        }
    }

    if ((line.role === "wall" || line.role === "divider") && Math.abs(nx) > 0.35) {
        vy = Math.max(vy, MIN_SLIDE_VY * 0.55)
        if (Math.abs(nx) > 0.65) {
            vx *= 0.35
        }
    }

    return { x, y, vx, vy, hit: true }
}

function getSpinnerEndpoints(
    spinner: SpinnerObstacle,
    elapsed: number
): { x1: number; y1: number; x2: number; y2: number } {
    const angle = spinner.phase + elapsed * spinner.speed
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    return {
        x1: spinner.cx - cos * spinner.armLength,
        y1: spinner.cy - sin * spinner.armLength,
        x2: spinner.cx + cos * spinner.armLength,
        y2: spinner.cy + sin * spinner.armLength,
    }
}

function edgeAtY(edge: Array<{ x: number; y: number }>, y: number): number {
    if (edge.length === 0) return 0
    if (y <= edge[0].y) return edge[0].x
    const last = edge[edge.length - 1]
    if (y >= last.y) return last.x
    for (let i = 0; i < edge.length - 1; i++) {
        const a = edge[i]
        const b = edge[i + 1]
        if (y >= a.y && y <= b.y) {
            const t = (y - a.y) / Math.max(0.001, b.y - a.y)
            return a.x + t * (b.x - a.x)
        }
    }
    return last.x
}

function channelActiveAtY(channel: TrailChannel, localY: number): boolean {
    if (channel.left.length < 2) return false
    const top = channel.left[0].y - 12
    const bottom = channel.left[channel.left.length - 1].y + 12
    return localY >= top && localY <= bottom
}

function constrainMarbleToTrail(
    x: number,
    y: number,
    vx: number,
    vy: number,
    radius: number,
    profiles: Array<{ profile: TrailProfile | undefined; localY: number }>
): { x: number; y: number; vx: number; vy: number } {
    const activeBounds: Array<{ left: number; right: number }> = []

    for (const { profile, localY } of profiles) {
        if (!profile || profile.channels.length === 0) continue

        for (const ch of profile.channels) {
            if (!channelActiveAtY(ch, localY)) continue
            const left = edgeAtY(ch.left, localY) + radius
            const right = edgeAtY(ch.right, localY) - radius
            if (right - left > radius) {
                activeBounds.push({ left, right })
            }
        }
    }

    if (activeBounds.length === 0) {
        return { x, y, vx, vy }
    }

    let best = activeBounds[0]
    let bestPenalty = Infinity
    for (const bounds of activeBounds) {
        if (x >= bounds.left && x <= bounds.right) {
            best = bounds
            bestPenalty = 0
            break
        }
        const penalty = Math.min(
            Math.abs(x - bounds.left),
            Math.abs(x - bounds.right),
            Math.abs(x - (bounds.left + bounds.right) / 2)
        )
        if (penalty < bestPenalty) {
            bestPenalty = penalty
            best = bounds
        }
    }

    let nx = x
    let nvx = vx
    if (nx < best.left) {
        nx = best.left
        nvx = Math.abs(nvx) * WALL_RESTITUTION
    } else if (nx > best.right) {
        nx = best.right
        nvx = -Math.abs(nvx) * WALL_RESTITUTION
    }

    return { x: nx, y, vx: nvx, vy }
}

function trailConstraintProfiles(
    segmentOffsets: Array<{ segment: CourseSegment; startY: number; endY: number }>,
    segIndex: number,
    localY: number
): Array<{ profile: TrailProfile | undefined; localY: number }> {
    const current = segmentOffsets[segIndex]
    const profiles: Array<{ profile: TrailProfile | undefined; localY: number }> = [
        { profile: current.segment.trailProfile, localY },
    ]

    const blendZone = 40
    if (localY < blendZone && segIndex > 0) {
        const prev = segmentOffsets[segIndex - 1]
        profiles.push({
            profile: prev.segment.trailProfile,
            localY: prev.endY - prev.startY - (blendZone - localY) * 0.5,
        })
    }
    if (current.endY - current.startY - localY < blendZone && segIndex < segmentOffsets.length - 1) {
        const next = segmentOffsets[segIndex + 1]
        profiles.push({
            profile: next.segment.trailProfile,
            localY: (blendZone - (current.endY - current.startY - localY)) * 0.5,
        })
    }

    return profiles
}

function channelCenterAtProgress(
    profile: TrailProfile | undefined,
    progress: number,
    trackWidth: number,
    localY: number
): number {
    if (!profile || profile.channels.length === 0) return trackWidth / 2

    const active = profile.channels.filter((ch) => channelActiveAtY(ch, localY))
    const channels = active.length > 0 ? active : [profile.channels[0]]

    if (channels.length === 1) {
        const ch = channels[0]
        const idx = Math.min(
            ch.left.length - 1,
            Math.max(0, Math.floor(progress * (ch.left.length - 1)))
        )
        return (ch.left[idx].x + ch.right[idx].x) / 2
    }

    const centers = channels.map(
        (ch) => (edgeAtY(ch.left, localY) + edgeAtY(ch.right, localY)) / 2
    )
    return centers.reduce((a, b) => a + b, 0) / centers.length
}

function applySegmentFlow(
    kind: SegmentKind,
    progress: number,
    x: number,
    y: number,
    vx: number,
    vy: number,
    trackWidth: number,
    marbleId: number,
    dt: number,
    trailProfile?: TrailProfile,
    localY = 0
): { vx: number; vy: number } {
    const center = channelCenterAtProgress(trailProfile, progress, trackWidth, localY)
    let nextVx = vx
    let nextVy = vy

    const slideBoost =
        kind === "drop" ? 85 : kind === "leap" && progress > 0.35 && progress < 0.6 ? 110 : 52
    nextVy += slideBoost * dt
    nextVx += (center - x) * 4.2 * dt

    switch (kind) {
        case "start":
            nextVy += 28 * dt
            break
        case "drop":
            nextVx += (center - x) * 2.5 * dt
            break
        case "zigzag":
            nextVx += (center - x) * 2.2 * dt
            break
        case "funnel":
        case "chokepoint":
        case "finish":
            nextVx += (center - x) * 3.8 * dt
            break
        case "spinner": {
            const swirl = Math.sin(progress * Math.PI * 4 + marbleId) * 80
            nextVx += swirl * dt
            break
        }
        case "split": {
            if (progress > 0.28 && progress < 0.72) {
                const lane = marbleId % 2 === 0 ? trackWidth * 0.28 : trackWidth * 0.72
                nextVx += (lane - x) * 3.2 * dt
            }
            break
        }
        case "leap": {
            if (progress > 0.35 && progress < 0.58) {
                nextVy += 75 * dt
            }
            break
        }
        case "crossover": {
            const wave = Math.sin(progress * Math.PI * 2 + marbleId * 0.9) * 70
            nextVx += wave * dt
            break
        }
        default:
            break
    }

    return { vx: nextVx, vy: nextVy }
}

function SegmentVisual({
    segment,
    trackWidth,
    index,
    elapsed,
}: {
    segment: CourseSegment
    trackWidth: number
    index: number
    elapsed: number
}) {
    const bg = TRAIL_BASE_COLOR

    return (
        <div
            style={{
                position: "relative",
                height: segment.height,
                width: trackWidth,
                background: bg,
                overflow: "hidden",
            }}
        >
            <TrailCutoutVisual
                profile={segment.trailProfile}
                width={trackWidth}
                height={segment.height}
                segmentId={segment.id}
            />
            <SegmentDecoration
                segment={segment}
                width={trackWidth}
                height={segment.height}
                elapsed={elapsed}
            />
            {segment.kind !== "start" && segment.kind !== "finish" && (
                <div
                    style={{
                        position: "absolute",
                        top: 10,
                        right: 12,
                        fontSize: 10,
                        letterSpacing: 0.8,
                        textTransform: "uppercase",
                        color: "#9B9A97",
                        fontWeight: 700,
                        background: "#FFFFFF",
                        border: "1px solid #E9E9E7",
                        borderRadius: 6,
                        padding: "3px 7px",
                    }}
                >
                    {segment.kind}
                </div>
            )}
            {segment.kind === "start" && (
                <>
                    <div
                        style={{
                            position: "absolute",
                            inset: 0,
                            display: "flex",
                            alignItems: "flex-start",
                            justifyContent: "center",
                            paddingTop: 14,
                            fontSize: 11,
                            fontWeight: 800,
                            letterSpacing: 2.5,
                            color: "#37352F",
                            pointerEvents: "none",
                        }}
                    >
                        LAUNCH
                    </div>
                    <div
                        style={{
                            position: "absolute",
                            left: "50%",
                            bottom: 10,
                            transform: "translateX(-50%)",
                            fontSize: 9,
                            fontWeight: 700,
                            letterSpacing: 1,
                            color: "#9B9A97",
                            textTransform: "uppercase",
                        }}
                    >
                        Gate
                    </div>
                </>
            )}
            {segment.kind === "finish" && (
                <>
                    <div
                        style={{
                            position: "absolute",
                            inset: 0,
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            background:
                                "repeating-linear-gradient(45deg, #37352F 0 10px, #FFFFFF 10px 20px)",
                            opacity: 0.08,
                        }}
                    />
                    <div
                        style={{
                            position: "absolute",
                            left: "50%",
                            bottom: 12,
                            transform: "translateX(-50%)",
                            fontSize: 11,
                            fontWeight: 800,
                            letterSpacing: 2,
                            color: "#37352F",
                            background: "#FFFFFF",
                            border: "1px solid #E9E9E7",
                            borderRadius: 6,
                            padding: "4px 10px",
                        }}
                    >
                        FINISH
                    </div>
                </>
            )}
        </div>
    )
}

function channelPolygon(channel: TrailChannel): string {
    if (channel.left.length < 2) return ""
    return [
        ...channel.left.map((p) => `${p.x},${p.y}`),
        ...channel.right
            .slice()
            .reverse()
            .map((p) => `${p.x},${p.y}`),
    ].join(" ")
}

function TrailCutoutVisual({
    profile,
    width,
    height,
    segmentId,
}: {
    profile?: TrailProfile
    width: number
    height: number
    segmentId: string
}) {
    if (!profile || profile.channels.length === 0) return null

    const maskId = `trail-mask-${segmentId}`
    const channels = profile.channels.filter((ch) => ch.left.length >= 2)

    return (
        <svg
            style={{
                position: "absolute",
                inset: 0,
                width: "100%",
                height: "100%",
                pointerEvents: "none",
                zIndex: 1,
            }}
        >
            <defs>
                <pattern
                    id={`cardboard-stripes-${segmentId}`}
                    patternUnits="userSpaceOnUse"
                    width="14"
                    height="14"
                >
                    <line x1="0" y1="14" x2="14" y2="0" stroke="rgba(0,0,0,0.07)" strokeWidth="1" />
                </pattern>
                <mask id={maskId}>
                    <rect x="0" y="0" width={width} height={height} fill="white" />
                    {channels.map((ch, i) => (
                        <polygon key={i} points={channelPolygon(ch)} fill="black" />
                    ))}
                </mask>
            </defs>
            <rect
                x="0"
                y="0"
                width={width}
                height={height}
                fill="#B8895A"
                mask={`url(#${maskId})`}
                opacity={0.97}
            />
            <rect
                x="0"
                y="0"
                width={width}
                height={height}
                fill={`url(#cardboard-stripes-${segmentId})`}
                mask={`url(#${maskId})`}
                opacity={0.18}
            />
            {channels.map((ch, i) => {
                const leftRail = ch.left.map((p) => `${p.x},${p.y}`).join(" ")
                const rightRail = ch.right.map((p) => `${p.x},${p.y}`).join(" ")
                return (
                    <g key={i}>
                        <polyline
                            points={leftRail}
                            fill="none"
                            stroke="#6B4423"
                            strokeWidth="3"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                        />
                        <polyline
                            points={rightRail}
                            fill="none"
                            stroke="#6B4423"
                            strokeWidth="3"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                        />
                    </g>
                )
            })}
        </svg>
    )
}

function SegmentDecoration({
    segment,
    width,
    height,
    elapsed,
}: {
    segment: CourseSegment
    width: number
    height: number
    elapsed: number
}) {
    return (
        <>
            {segment.obstacles.map((obs, i) => {
                if (obs.kind === "circle") {
                    return (
                        <div
                            key={i}
                            style={{
                                position: "absolute",
                                left: obs.cx - obs.r,
                                top: obs.cy - obs.r,
                                width: obs.r * 2,
                                height: obs.r * 2,
                                borderRadius: "50%",
                                zIndex: 2,
                                background:
                                    "radial-gradient(circle at 35% 30%, #FFEAA7 0%, #FDCB6E 55%, #E17055 100%)",
                                boxShadow:
                                    "0 2px 0 #C0392B, 0 4px 12px rgba(225,112,85,0.35)",
                                border: "2px solid rgba(255,255,255,0.6)",
                            }}
                        />
                    )
                }

                if (obs.kind === "block") {
                    return null
                }

                if (obs.kind === "line") {
                    return null
                }

                if (obs.kind === "spinner") {
                    const endpoints = getSpinnerEndpoints(obs, elapsed)
                    const dx = endpoints.x2 - endpoints.x1
                    const dy = endpoints.y2 - endpoints.y1
                    const length = Math.hypot(dx, dy)
                    const angle = (Math.atan2(dy, dx) * 180) / Math.PI
                    return (
                        <div key={i}>
                            <div
                                style={{
                                    position: "absolute",
                                    left: obs.cx - obs.armLength * 0.55,
                                    top: obs.cy - obs.armLength * 0.55,
                                    width: obs.armLength * 1.1,
                                    height: obs.armLength * 1.1,
                                    borderRadius: "50%",
                                    border: "2px dashed #DDE1E6",
                                }}
                            />
                            <div
                                style={{
                                    position: "absolute",
                                    left: endpoints.x1,
                                    top: endpoints.y1 - obs.armWidth / 2,
                                    width: length,
                                    height: obs.armWidth,
                                    transformOrigin: "0 50%",
                                    transform: `rotate(${angle}deg)`,
                                    background:
                                        "linear-gradient(90deg, #74B9FF, #0984E3)",
                                    borderRadius: obs.armWidth / 2,
                                    boxShadow: "0 2px 8px rgba(9,132,227,0.35)",
                                }}
                            />
                            <div
                                style={{
                                    position: "absolute",
                                    left: obs.cx - 6,
                                    top: obs.cy - 6,
                                    width: 12,
                                    height: 12,
                                    borderRadius: "50%",
                                    background: "#0984E3",
                                    border: "2px solid #fff",
                                }}
                            />
                        </div>
                    )
                }

                return null
            })}

            {segment.kind === "drop" && (
                <div
                    style={{
                        position: "absolute",
                        left: "50%",
                        top: "18%",
                        transform: "translateX(-50%)",
                        fontSize: 22,
                        opacity: 0.1,
                        pointerEvents: "none",
                    }}
                >
                    ↓
                </div>
            )}
        </>
    )
}

function Marble({
    color,
    x,
    y,
    size,
    selected,
    rank,
}: {
    color: string
    x: number
    y: number
    size: number
    selected?: boolean
    rank?: number | null
}) {
    const swirlOffset = ((color.charCodeAt(1) + color.charCodeAt(4)) % 20) - 10

    return (
        <div
            style={{
                position: "absolute",
                left: x - size / 2,
                top: y - size / 2,
                width: size,
                height: size,
                borderRadius: "50%",
                zIndex: selected ? 5 : 2,
                boxShadow: selected
                    ? `0 0 0 3px #fff, 0 0 0 5px ${color}, 0 4px 16px ${color}66`
                    : `0 3px 6px rgba(0,0,0,0.28), 0 1px 2px rgba(0,0,0,0.15)`,
            }}
        >
            <div
                style={{
                    position: "absolute",
                    inset: 0,
                    borderRadius: "50%",
                    background: `radial-gradient(circle at 50% 58%, rgba(0,0,0,0.35) 0%, transparent 55%), radial-gradient(circle at 38% 32%, rgba(255,255,255,0.92) 0%, rgba(255,255,255,0.15) 12%, transparent 28%), radial-gradient(circle at 50% 50%, ${color} 0%, ${color}cc 55%, ${color}88 100%)`,
                    border: "1px solid rgba(255,255,255,0.45)",
                }}
            />
            <div
                style={{
                    position: "absolute",
                    left: `${38 + swirlOffset * 0.3}%`,
                    top: `${36 + swirlOffset * 0.2}%`,
                    width: "46%",
                    height: "46%",
                    borderRadius: "50%",
                    background: `radial-gradient(circle at 35% 35%, rgba(255,255,255,0.75) 0%, rgba(255,255,255,0.2) 35%, ${color}99 70%, transparent 100%)`,
                    opacity: 0.88,
                    mixBlendMode: "soft-light",
                }}
            />
            <div
                style={{
                    position: "absolute",
                    left: "18%",
                    top: "14%",
                    width: "28%",
                    height: "22%",
                    borderRadius: "50%",
                    background:
                        "radial-gradient(ellipse at 50% 50%, rgba(255,255,255,0.95) 0%, rgba(255,255,255,0.4) 45%, transparent 100%)",
                    transform: "rotate(-25deg)",
                }}
            />
            {rank != null && (
                <div
                    style={{
                        position: "absolute",
                        inset: 0,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        fontSize: size * 0.42,
                        fontWeight: 800,
                        color: "#fff",
                        textShadow: "0 1px 2px rgba(0,0,0,0.45)",
                    }}
                >
                    {rank}
                </div>
            )}
        </div>
    )
}

function formatRaceTime(seconds: number): string {
    const mins = Math.floor(seconds / 60)
    const secs = seconds % 60
    return mins > 0
        ? `${mins}:${secs.toFixed(1).padStart(4, "0")}`
        : `${secs.toFixed(1)}s`
}

export default function MarbleRace(props: {
    segmentCount?: number
    trackWidth?: number
    marbleSize?: number
    backgroundColor?: string
    accentColor?: string
    autoScroll?: boolean
    difficulty?: Difficulty
}) {
    const {
        segmentCount = 10,
        trackWidth = 360,
        marbleSize = 22,
        backgroundColor = "#FBFBFA",
        accentColor = "#2383E2",
        autoScroll = true,
        difficulty = "intermediate",
    } = props

    const [phase, setPhase] = useState<Phase>("betting")
    const [bet, setBet] = useState<number | null>(null)
    const [raceSeed, setRaceSeed] = useState(42)
    const [marbles, setMarbles] = useState<MarbleState[]>([])
    const [winnerId, setWinnerId] = useState<number | null>(null)
    const [raceElapsed, setRaceElapsed] = useState(0)

    const scrollRef = useRef<HTMLDivElement>(null)
    const rafRef = useRef<number | null>(null)
    const startTimeRef = useRef<number>(0)
    const lastFrameRef = useRef<number>(0)
    const finishOrderRef = useRef<number[]>([])
    const racingRef = useRef(false)
    const marblesRef = useRef<MarbleState[]>([])

    const course = useMemo(
        () => generateCourse(segmentCount, raceSeed, difficulty, trackWidth),
        [segmentCount, raceSeed, difficulty, trackWidth]
    )

    const segmentOffsets = useMemo(() => {
        let y = 0
        return course.map((seg) => {
            const start = y
            y += seg.height
            return { segment: seg, startY: start, endY: y }
        })
    }, [course])

    const totalHeight = segmentOffsets[segmentOffsets.length - 1]?.endY ?? 0

    const bettingMarblePositions = useMemo(() => {
        const startSeg = course[0]
        const y = 72
        const center = channelCenterAtProgress(startSeg?.trailProfile, 0.35, trackWidth, y)
        return MARBLE_COLORS.map((_, id) => ({
            x: center + (id - (LANE_COUNT - 1) / 2) * (marbleSize * 0.42),
            y,
        }))
    }, [course, trackWidth, marbleSize])

    const initMarbles = useCallback((): MarbleState[] => {
        const startSeg = course[0]
        const spawnY = 52
        const spawnCenter = channelCenterAtProgress(
            startSeg?.trailProfile,
            0.35,
            trackWidth,
            spawnY
        )
        return MARBLE_COLORS.map((_, id) => {
            const rand = mulberry32(raceSeed + id * 17)
            const stackOffset = (id - (LANE_COUNT - 1) / 2) * (marbleSize * 0.42)
            return {
                id,
                y: spawnY + rand() * 6,
                x: spawnCenter + stackOffset + (rand() - 0.5) * 4,
                vx: (rand() - 0.5) * 6,
                vy: 24 + rand() * 10,
                finished: false,
                finishTime: null,
                rank: null,
            }
        })
    }, [raceSeed, trackWidth, course, marbleSize])

    const startRace = () => {
        if (bet === null) return
        const nextSeed = Math.floor(Math.random() * 1_000_000)
        finishOrderRef.current = []
        racingRef.current = true
        setWinnerId(null)
        setRaceSeed(nextSeed)
        setRaceElapsed(0)
        setPhase("racing")
    }

    useEffect(() => {
        if (phase !== "racing") return

        const initial = initMarbles()
        marblesRef.current = initial
        setMarbles(initial)
        startTimeRef.current = performance.now()
        lastFrameRef.current = performance.now()
        racingRef.current = true

        const tick = (now: number) => {
            if (!racingRef.current) return

            const dt = Math.min(0.032, (now - lastFrameRef.current) / 1000)
            lastFrameRef.current = now
            const elapsed = (now - startTimeRef.current) / 1000
            setRaceElapsed(elapsed)

            const radius = marbleSize / 2
            let finishedCount = 0

            const next = marblesRef.current.map((marble) => {
                if (marble.finished) {
                    finishedCount++
                    return marble
                }

                let { x, y, vx, vy } = marble

                let currentSeg = segmentOffsets[0]
                for (const entry of segmentOffsets) {
                    if (y >= entry.startY && y < entry.endY) {
                        currentSeg = entry
                        break
                    }
                    if (y >= entry.endY) currentSeg = entry
                }

                const localY = y - currentSeg.startY
                const localProgress =
                    localY / Math.max(1, currentSeg.endY - currentSeg.startY)

                vy += GRAVITY * dt
                vx *= AIR_DRAG
                vy *= AIR_DRAG

                const flow = applySegmentFlow(
                    currentSeg.segment.kind,
                    localProgress,
                    x,
                    y,
                    vx,
                    vy,
                    trackWidth,
                    marble.id,
                    dt,
                    currentSeg.segment.trailProfile,
                    localY
                )
                vx = flow.vx
                vy = flow.vy

                x += vx * dt
                y += vy * dt

                const currentSegIndex = segmentOffsets.indexOf(currentSeg)
                const trailProfiles = trailConstraintProfiles(
                    segmentOffsets,
                    currentSegIndex,
                    localY
                )

                const trailClamp = constrainMarbleToTrail(
                    x,
                    y,
                    vx,
                    vy,
                    radius,
                    trailProfiles
                )
                x = trailClamp.x
                vx = trailClamp.vx
                vy = trailClamp.vy

                const collisionSegments = [currentSeg]
                if (localY < radius * 4 && currentSegIndex > 0) {
                    collisionSegments.push(segmentOffsets[currentSegIndex - 1])
                }
                if (
                    currentSeg.endY - y < radius * 4 &&
                    currentSegIndex < segmentOffsets.length - 1
                ) {
                    collisionSegments.push(segmentOffsets[currentSegIndex + 1])
                }

                for (let pass = 0; pass < COLLISION_PASSES; pass++) {
                    for (const segEntry of collisionSegments) {
                        for (const obs of segEntry.segment.obstacles) {
                        if (obs.kind === "circle") {
                            const hit = resolveCircleCollision(
                                x,
                                y,
                                radius,
                                vx,
                                vy,
                                obs.cx,
                                segEntry.startY + obs.cy,
                                obs.r,
                                OBSTACLE_RESTITUTION
                            )
                            x = hit.x
                            y = hit.y
                            vx = hit.vx
                            vy = hit.vy
                        } else if (obs.kind === "block") {
                            const hit = resolveBlockCollision(
                                x,
                                y,
                                radius,
                                vx,
                                vy,
                                {
                                    ...obs,
                                    y: segEntry.startY + obs.y,
                                },
                                OBSTACLE_RESTITUTION,
                                dt
                            )
                            x = hit.x
                            y = hit.y
                            vx = hit.vx
                            vy = hit.vy
                        } else if (obs.kind === "line") {
                            const lineRestitution =
                                obs.role === "wall" || obs.role === "divider"
                                    ? WALL_RESTITUTION
                                    : OBSTACLE_RESTITUTION
                            const hit = resolveLineCollision(
                                x,
                                y,
                                radius,
                                vx,
                                vy,
                                {
                                    ...obs,
                                    y1: segEntry.startY + obs.y1,
                                    y2: segEntry.startY + obs.y2,
                                },
                                lineRestitution,
                                dt
                            )
                            x = hit.x
                            y = hit.y
                            vx = hit.vx
                            vy = hit.vy
                        } else if (obs.kind === "spinner") {
                            const endpoints = getSpinnerEndpoints(obs, elapsed)
                            const hit = resolveLineCollision(
                                x,
                                y,
                                radius,
                                vx,
                                vy,
                                {
                                    kind: "line",
                                    x1: endpoints.x1,
                                    y1: segEntry.startY + endpoints.y1,
                                    x2: endpoints.x2,
                                    y2: segEntry.startY + endpoints.y2,
                                    thickness: obs.armWidth,
                                },
                                OBSTACLE_RESTITUTION,
                                dt
                            )
                            x = hit.x
                            y = hit.y
                            vx = hit.vx
                            vy = hit.vy
                            if (hit.hit) {
                                vx += Math.cos(elapsed * obs.speed + obs.phase) * 60 * dt
                                vy += Math.sin(elapsed * obs.speed + obs.phase) * 40 * dt
                            }
                        }
                        }
                    }
                }

                const postLocalY = y - currentSeg.startY
                const postTrailProfiles = trailConstraintProfiles(
                    segmentOffsets,
                    currentSegIndex,
                    postLocalY
                )
                for (let trailPass = 0; trailPass < 3; trailPass++) {
                    const trailFix = constrainMarbleToTrail(
                        x,
                        y,
                        vx,
                        vy,
                        radius,
                        postTrailProfiles
                    )
                    x = trailFix.x
                    vx = trailFix.vx
                    vy = trailFix.vy
                }

                if (
                    vy < MIN_SLIDE_VY &&
                    y < totalHeight - radius - 12 &&
                    y > segmentOffsets[0].endY
                ) {
                    vy = MIN_SLIDE_VY
                }

                if (
                    vy < 50 &&
                    Math.abs(vx) < 35 &&
                    y > segmentOffsets[0].endY &&
                    y < totalHeight - radius - 12
                ) {
                    vy = Math.max(vy, MIN_SLIDE_VY * 0.75)
                    const guideX = channelCenterAtProgress(
                        currentSeg.segment.trailProfile,
                        localProgress,
                        trackWidth,
                        postLocalY
                    )
                    vx += (guideX - x) * 2.5 * dt
                }

                const finished = y >= totalHeight - radius - 8
                if (finished) {
                    finishedCount++
                    if (!finishOrderRef.current.includes(marble.id)) {
                        finishOrderRef.current.push(marble.id)
                    }
                }

                return {
                    ...marble,
                    x,
                    y: Math.min(y, totalHeight - radius),
                    vx,
                    vy,
                    finished,
                    finishTime:
                        finished && marble.finishTime == null ? elapsed : marble.finishTime,
                }
            })

            for (let i = 0; i < next.length; i++) {
                for (let j = i + 1; j < next.length; j++) {
                    if (next[i].finished || next[j].finished) continue

                    const a = next[i]
                    const b = next[j]
                    const dx = b.x - a.x
                    const dy = b.y - a.y
                    const dist = Math.hypot(dx, dy)
                    const minDist = marbleSize

                    if (dist >= minDist || dist === 0) continue

                    const nx = dx / dist
                    const ny = dy / dist
                    const overlap = minDist - dist

                    next[i] = {
                        ...next[i],
                        x: a.x - nx * overlap * 0.5,
                        y: a.y - ny * overlap * 0.5,
                    }
                    next[j] = {
                        ...next[j],
                        x: b.x + nx * overlap * 0.5,
                        y: b.y + ny * overlap * 0.5,
                    }

                    const relVx = b.vx - a.vx
                    const relVy = b.vy - a.vy
                    const relDot = relVx * nx + relVy * ny
                    if (relDot >= 0) continue

                    const impulse = (-(1 + MARBLE_RESTITUTION) * relDot) / 2
                    next[i] = {
                        ...next[i],
                        vx: next[i].vx - impulse * nx,
                        vy: next[i].vy - impulse * ny,
                    }
                    next[j] = {
                        ...next[j],
                        vx: next[j].vx + impulse * nx,
                        vy: next[j].vy + impulse * ny,
                    }
                }
            }

            const withRanks = next.map((m) => {
                const rankIndex = finishOrderRef.current.indexOf(m.id)
                return {
                    ...m,
                    rank: rankIndex >= 0 ? rankIndex + 1 : null,
                }
            })

            marblesRef.current = withRanks
            setMarbles(withRanks)

            if (finishedCount >= 5) {
                racingRef.current = false
                const winner = finishOrderRef.current[0] ?? null
                setWinnerId(winner)
                setPhase("finished")
                return
            }

            rafRef.current = requestAnimationFrame(tick)
        }

        rafRef.current = requestAnimationFrame(tick)
        return () => {
            racingRef.current = false
            if (rafRef.current) cancelAnimationFrame(rafRef.current)
        }
    }, [phase, raceSeed, initMarbles, segmentOffsets, totalHeight, trackWidth, marbleSize])

    useEffect(() => {
        if (!autoScroll || phase !== "racing" || !scrollRef.current || marbles.length === 0) return

        const leaderY = Math.max(...marbles.map((m) => m.y))
        const viewport = scrollRef.current.clientHeight
        const target = Math.max(0, leaderY - viewport * 0.35)
        scrollRef.current.scrollTo({ top: target, behavior: "smooth" })
    }, [marbles, phase, autoScroll])

    const reset = () => {
        racingRef.current = false
        finishOrderRef.current = []
        setPhase("betting")
        setBet(null)
        setMarbles([])
        setWinnerId(null)
        setRaceElapsed(0)
        scrollRef.current?.scrollTo({ top: 0 })
    }

    const betWon = winnerId !== null && bet === winnerId

    return (
        <div
            style={{
                width: "100%",
                height: "100%",
                minHeight: 520,
                display: "flex",
                flexDirection: "column",
                background: backgroundColor,
                color: "#37352F",
                fontFamily: '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
                borderRadius: 20,
                overflow: "hidden",
                boxShadow: "0 1px 3px rgba(0,0,0,0.06), 0 8px 32px rgba(0,0,0,0.08)",
                border: "1px solid #E9E9E7",
            }}
        >
            <div
                style={{
                    padding: "18px 20px 14px",
                    borderBottom: "1px solid #E9E9E7",
                    background: "#FFFFFF",
                }}
            >
                <div
                    style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "flex-start",
                        gap: 12,
                    }}
                >
                    <div>
                        <div
                            style={{
                                fontSize: 20,
                                fontWeight: 800,
                                letterSpacing: -0.5,
                                color: "#37352F",
                            }}
                        >
                            Marble Rush
                        </div>
                        <div
                            style={{
                                fontSize: 13,
                                color: "#787774",
                                marginTop: 4,
                                fontWeight: 500,
                            }}
                        >
                            {phase === "betting"
                                ? "Pick your marble — matched glass marbles, fair start"
                                : "Pick your marble and watch the chaos unfold"}
                        </div>
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 6 }}>
                        {(phase === "racing" || phase === "finished") && (
                            <div
                                style={{
                                    padding: "5px 10px",
                                    borderRadius: 8,
                                    fontSize: 11,
                                    fontWeight: 700,
                                    fontVariantNumeric: "tabular-nums",
                                    background: "#F7F7F5",
                                    color: "#37352F",
                                    border: "1px solid #E9E9E7",
                                }}
                            >
                                {formatRaceTime(raceElapsed)}
                            </div>
                        )}
                        {phase === "finished" && (
                        <motion.div
                            initial={{ scale: 0.92, opacity: 0 }}
                            animate={{ scale: 1, opacity: 1 }}
                            style={{
                                padding: "6px 12px",
                                borderRadius: 999,
                                fontSize: 12,
                                fontWeight: 700,
                                background: betWon ? "#E8F8EF" : "#FFF0F0",
                                color: betWon ? "#1B8A4B" : "#E03E3E",
                                border: `1px solid ${betWon ? "#B8E6CC" : "#FFD0D0"}`,
                                whiteSpace: "nowrap",
                            }}
                        >
                            {betWon ? "You won!" : "So close!"}
                        </motion.div>
                        )}
                    </div>
                </div>

                <div
                    style={{
                        display: "flex",
                        gap: 8,
                        marginTop: 16,
                        flexWrap: "wrap",
                    }}
                >
                    {MARBLE_COLORS.map((color, id) => {
                        const selected = bet === id
                        const disabled = phase === "racing"
                        return (
                            <button
                                key={id}
                                onClick={() => !disabled && setBet(id)}
                                disabled={disabled}
                                style={{
                                    flex: "1 1 58px",
                                    minWidth: 58,
                                    border: selected
                                        ? `2px solid ${color}`
                                        : "1.5px solid #E9E9E7",
                                    background: selected ? `${color}12` : "#FFFFFF",
                                    borderRadius: 14,
                                    padding: "10px 6px",
                                    cursor: disabled ? "default" : "pointer",
                                    opacity: disabled && !selected ? 0.45 : 1,
                                    display: "flex",
                                    flexDirection: "column",
                                    alignItems: "center",
                                    gap: 5,
                                    boxShadow: selected
                                        ? `0 0 0 3px ${color}22`
                                        : "0 1px 2px rgba(0,0,0,0.04)",
                                    transition: "all 0.15s ease",
                                }}
                            >
                                <div
                                    style={{
                                        width: 20,
                                        height: 20,
                                        borderRadius: "50%",
                                        position: "relative",
                                        boxShadow: `0 2px 6px ${color}44`,
                                    }}
                                >
                                    <div
                                        style={{
                                            position: "absolute",
                                            inset: 0,
                                            borderRadius: "50%",
                                            background: `radial-gradient(circle at 38% 32%, rgba(255,255,255,0.9) 0%, transparent 25%), radial-gradient(circle at 50% 50%, ${color} 0%, ${color}cc 100%)`,
                                            border: "1px solid rgba(255,255,255,0.5)",
                                        }}
                                    />
                                    <div
                                        style={{
                                            position: "absolute",
                                            left: "16%",
                                            top: "12%",
                                            width: "30%",
                                            height: "24%",
                                            borderRadius: "50%",
                                            background:
                                                "radial-gradient(ellipse, rgba(255,255,255,0.9) 0%, transparent 100%)",
                                        }}
                                    />
                                </div>
                                <span
                                    style={{
                                        fontSize: 10,
                                        fontWeight: 700,
                                        color: selected ? "#37352F" : "#787774",
                                    }}
                                >
                                    {MARBLE_NAMES[id]}
                                </span>
                            </button>
                        )
                    })}
                </div>

                <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
                    {phase !== "racing" && (
                        <button
                            onClick={phase === "finished" ? reset : startRace}
                            disabled={phase === "betting" && bet === null}
                            style={{
                                flex: 1,
                                padding: "12px 16px",
                                borderRadius: 12,
                                border: "none",
                                fontWeight: 700,
                                fontSize: 14,
                                cursor:
                                    bet === null && phase === "betting"
                                        ? "not-allowed"
                                        : "pointer",
                                background:
                                    bet === null && phase === "betting"
                                        ? "#F1F1EF"
                                        : accentColor,
                                color:
                                    bet === null && phase === "betting"
                                        ? "#9B9A97"
                                        : "#FFFFFF",
                                boxShadow:
                                    bet === null && phase === "betting"
                                        ? "none"
                                        : "0 2px 0 rgba(0,0,0,0.08), 0 4px 12px rgba(35,131,226,0.25)",
                            }}
                        >
                            {phase === "finished" ? "Race Again" : "Start Race"}
                        </button>
                    )}
                    {phase === "racing" && (
                        <div
                            style={{
                                flex: 1,
                                padding: "12px 16px",
                                borderRadius: 12,
                                textAlign: "center",
                                fontWeight: 700,
                                fontSize: 14,
                                background: "#F7F7F5",
                                color: accentColor,
                                border: "1px solid #E9E9E7",
                            }}
                        >
                            Race in progress…
                        </div>
                    )}
                </div>
            </div>

            <div
                ref={scrollRef}
                style={{
                    flex: 1,
                    overflowY: "auto",
                    overflowX: "hidden",
                    position: "relative",
                    scrollBehavior: "smooth",
                    background: "#F1F1EF",
                }}
            >
                <div
                    style={{
                        position: "relative",
                        width: trackWidth,
                        height: totalHeight,
                        margin: "12px auto",
                        background: "#FFFFFF",
                        borderRadius: 16,
                        border: "1px solid #E9E9E7",
                        boxShadow: "inset 0 2px 8px rgba(0,0,0,0.03)",
                        overflow: "hidden",
                    }}
                >
                    {course.map((segment, i) => (
                        <div
                            key={segment.id}
                            style={{
                                position: "absolute",
                                top: segmentOffsets[i].startY,
                                left: 0,
                                right: 0,
                            }}
                        >
                            <SegmentVisual
                                segment={segment}
                                trackWidth={trackWidth}
                                index={i}
                                elapsed={raceElapsed}
                            />
                        </div>
                    ))}

                    {(phase === "racing" || phase === "finished") &&
                        marbles.map((marble) => (
                            <Marble
                                key={marble.id}
                                color={MARBLE_COLORS[marble.id]}
                                x={marble.x}
                                y={marble.y}
                                size={marbleSize}
                                selected={bet === marble.id}
                                rank={phase === "finished" ? marble.rank : null}
                            />
                        ))}

                    {phase === "betting" &&
                        MARBLE_COLORS.map((color, id) => (
                            <Marble
                                key={id}
                                color={color}
                                x={bettingMarblePositions[id].x}
                                y={bettingMarblePositions[id].y}
                                size={marbleSize}
                                selected={bet === id}
                            />
                        ))}

                    <AnimatePresence>
                        {phase === "finished" && winnerId !== null && (
                            <motion.div
                                initial={{ opacity: 0, y: 12, scale: 0.95 }}
                                animate={{ opacity: 1, y: 0, scale: 1 }}
                                exit={{ opacity: 0 }}
                                transition={{ type: "spring", stiffness: 420, damping: 28 }}
                                style={{
                                    position: "sticky",
                                    bottom: 20,
                                    margin: "0 auto",
                                    width: "fit-content",
                                    padding: "12px 20px",
                                    borderRadius: 999,
                                    background: "#FFFFFF",
                                    fontSize: 14,
                                    fontWeight: 800,
                                    color: "#37352F",
                                    border: `2px solid ${MARBLE_COLORS[winnerId]}`,
                                    boxShadow: `0 4px 20px ${MARBLE_COLORS[winnerId]}33, 0 1px 3px rgba(0,0,0,0.08)`,
                                }}
                            >
                                {MARBLE_NAMES[winnerId]} wins!
                            </motion.div>
                        )}
                    </AnimatePresence>
                </div>
            </div>
        </div>
    )
}

addPropertyControls(MarbleRace, {
    difficulty: {
        type: ControlType.Enum,
        title: "Difficulty",
        options: ["beginner", "intermediate", "advanced"],
        optionTitles: ["Beginner", "Intermediate", "Advanced"],
        defaultValue: "intermediate",
    },
    segmentCount: {
        type: ControlType.Number,
        title: "Segments",
        min: 4,
        max: 20,
        step: 1,
        defaultValue: 10,
    },
    trackWidth: {
        type: ControlType.Number,
        title: "Track Width",
        min: 280,
        max: 600,
        step: 10,
        defaultValue: 360,
    },
    marbleSize: {
        type: ControlType.Number,
        title: "Marble Size",
        min: 14,
        max: 36,
        step: 1,
        defaultValue: 22,
    },
    backgroundColor: {
        type: ControlType.Color,
        title: "Background",
        defaultValue: "#FBFBFA",
    },
    accentColor: {
        type: ControlType.Color,
        title: "Accent",
        defaultValue: "#2383E2",
    },
    autoScroll: {
        type: ControlType.Boolean,
        title: "Auto Scroll",
        defaultValue: true,
    },
})
