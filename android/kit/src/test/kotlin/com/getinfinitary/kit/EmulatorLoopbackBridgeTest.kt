package com.getinfinitary.kit

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

/**
 * The bridge that carries the emulator's loopback ports to the test home over the emulator's network instead of
 * `adb reverse`, so a journey keeps reaching its home through an adb drop (INF-16480's answer, "let journeys run through
 * a drop"). The computer here listens at `::1`, standing in for the emulator's 10.0.2.2, so the bridge can listen at
 * 127.0.0.1 on the same port numbers, as it does on the emulator.
 */
class EmulatorLoopbackBridgeTest {
    private val computer: InetAddress = InetAddress.getByName("::1")
    private val bridge = EmulatorLoopbackBridge("::1")
    private val servers = CopyOnWriteArrayList<ServerSocket>()
    private val programs = CopyOnWriteArrayList<Process>()
    @get:Rule val folder = TemporaryFolder()

    @After fun close() {
        programs.forEach { it.destroyForcibly().waitFor() }
        bridge.close()
        servers.forEach { it.close() }
    }

    private fun listen(): ServerSocket = ServerSocket().apply { bind(InetSocketAddress(computer, 0)); servers.add(this) }

    /** A phone port something else holds, as an app on the emulator can. */
    private fun taken(): Int =
        ServerSocket().apply { bind(InetSocketAddress("127.0.0.1", 0)); servers.add(this) }.localPort

    /** The home's control, answering each request's first line with the JSON `answer` gives it, or 404 for none. */
    private fun control(answer: (String) -> String?): Int {
        val control = listen()
        thread {
            while (!control.isClosed) {
                val socket = runCatching { control.accept() }.getOrNull() ?: return@thread
                socket.use {
                    val head = it.getInputStream().bufferedReader().readLine() ?: return@use
                    val body = answer(head)
                    val said = if (body == null) "HTTP/1.1 404 Not Found\r\n\r\n" else "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n$body"
                    it.getOutputStream().write(said.toByteArray())
                }
            }
        }
        return control.localPort
    }

    /** The bridge as the runner starts it, in a process of its own whose output is `bridge.log`. */
    private fun program(ready: File, ports: String, vararg follow: String): Process =
        ProcessBuilder(
            File(System.getProperty("java.home"), "bin/java").path,
            "-cp", System.getProperty("java.class.path"),
            EmulatorLoopbackBridge::class.java.name,
            "::1", ready.path, ports, *follow,
        ).redirectError(ProcessBuilder.Redirect.DISCARD).start().also(programs::add)

    private fun phone(port: Int) = Socket("127.0.0.1", port).apply { soTimeout = 10_000 }

    @Test fun aPhoneConnectionReachesTheComputerBothWays() {
        val home = listen()
        val at = bridge.carry(home.localPort, 0)
        val answered = thread {
            home.accept().use { socket ->
                val asked = socket.getInputStream().readBytes().decodeToString()
                socket.getOutputStream().write("heard $asked".toByteArray())
            }
        }
        phone(at).use { socket ->
            socket.getOutputStream().write("hello".toByteArray())
            socket.shutdownOutput()
            assertEquals("heard hello", socket.getInputStream().readBytes().decodeToString())
        }
        answered.join(10_000)
    }

    /** The relay's drop control closes the computer's side of each pair; the phone's side must end with it. */
    @Test fun theComputerClosingEndsThePhonesSide() {
        val home = listen()
        val at = bridge.carry(home.localPort, 0)
        thread { home.accept().close() }
        phone(at).use { socket -> assertEquals(-1, socket.getInputStream().read()) }
    }

    @Test fun aDialTheComputerRefusesClosesThePhonesSide() {
        val refusing = listen().also { it.close() }.localPort
        val at = bridge.carry(refusing, 0)
        phone(at).use { socket -> assertEquals(-1, socket.getInputStream().read()) }
    }

    /**
     * The move-reach home lists each port it opens mid-journey in `reach-listens` (tests/helpers/phoneMoveReach.ts) and
     * lets the phone dial it once told `reach-forwarded-<port>`.
     */
    @Test fun aPortTheHomeListsMidJourneyIsCarriedAndTheHomeTold() {
        val opened = listen()
        val told = AtomicInteger()
        val control = control { head ->
            when {
                head.startsWith("GET /token/reach-listens ") -> """{"listens":["127.0.0.1:${opened.localPort}"]}"""
                head.startsWith("POST /token/reach-forwarded-${opened.localPort} ") -> {
                    told.incrementAndGet()
                    """{"forwarded":[${opened.localPort}]}"""
                }
                else -> null
            }
        }
        bridge.follow("http://127.0.0.1:$control/token", "reach-listens")
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10)
        while (told.get() == 0 && System.nanoTime() < deadline) Thread.sleep(50)
        assertEquals("The home is told once", 1, told.get())
        thread { opened.accept().use { it.getOutputStream().write("reached".toByteArray()) } }
        phone(opened.localPort).use { socket ->
            assertEquals("reached", socket.getInputStream().readBytes().decodeToString())
        }
    }

    /**
     * Release run 52729544681 stopped on a bridge that quit with nothing in its log (INF-23552). On Android an uncaught
     * error reaches only the device log, so this reads what the bridge itself printed, never the JVM's own words.
     */
    @Test fun aTakenPortEndsTheBridgeWithThePortInItsLog() {
        val held = taken()
        val ready = File(folder.root, "bridge.ready")
        val program = program(ready, "$held")
        val log = program.inputStream.bufferedReader().readText()
        assertEquals(1, program.waitFor())
        assertTrue(log, log.contains("Could not listen at 127.0.0.1:$held: "))
        assertFalse(ready.exists())
    }

    /** The same port taken mid-journey leaves the bridge carrying the others, so its log is all that names it. */
    @Test(timeout = 30_000) fun aTakenPortTheHomeListsMidJourneyIsNamedInTheLog() {
        val held = taken()
        val control = control { head ->
            if (head.startsWith("GET /token/standby-state ")) """{"listens":["127.0.0.1:$held"]}""" else null
        }
        val program = program(File(folder.root, "bridge.ready"), "", "http://127.0.0.1:$control/token", "standby-state")
        val named = program.inputStream.bufferedReader().lineSequence().first { it.contains(":$held") }
        assertTrue(named, named.contains("Could not listen at 127.0.0.1:$held: "))
        assertTrue(program.isAlive)
    }

    @Test fun readsTheListedPortsOfEachAnswerShape() {
        assertEquals(listOf(52311, 52312), EmulatorLoopbackBridge.listedPorts("""{"listens":["127.0.0.1:52311","localhost:52312"]}"""))
        assertTrue(EmulatorLoopbackBridge.listedPorts("""{"listens":[]}""").isEmpty())
        assertTrue(EmulatorLoopbackBridge.listedPorts("""{"running":false}""").isEmpty())
    }
}
