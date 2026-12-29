# Benchmark: how well does the LLM server handle several interviews at the same time?
#
# Goal is to test which model between "gemma-4-26B_q4_0" and "Qwen3.6-35B-A3B-UD-IQ4_XS"
# respond better when put in a scenario where 3 interview are happening at the same time.
# In a second time, find which model can deal with more interviews at the same time.
# 
# Script:
# It sends `parallel` requests at once (like 3 candidates talking together), repeats that
# for `rounds` rounds, and measures two things per request:
#   - time to first token (how long until the interviewer starts to answer)
#   - speed (tokens per second once the answer is flowing)
# Then it prints the median and the slowest 5% of the first-token times.
import os, time, asyncio, statistics
from openai import AsyncOpenAI

###
### I want to check the memory pressure on the mac at the same time
###
MAC_HOST = "matthieumoreau@mac-studio"

async def mac_free_pct():
    """Ask the Mac for its free memory %."""
    proc = await asyncio.create_subprocess_exec(
        "ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=3", MAC_HOST,
        "sysctl", "-n", "kern.memorystatus_level",
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
    try:
        # Never wait more than 5 s: a stuck SSH call must not freeze the monitor.
        out, _ = await asyncio.wait_for(proc.communicate(), timeout=5)
    except asyncio.TimeoutError:
        proc.kill()
        return "timeout"
    return (out.decode().strip() + "%") if out.strip() else "ssh error"


###
###
###

# llama-server speaks the OpenAI API
client = AsyncOpenAI(base_url=os.environ["LLM_BASE_URL"], api_key=os.environ["LLM_API_KEY"])
MODEL = "interviewer"

# Imitate a real context prompt
SYSTEM = "You are a demanding but fair job interviewer for a junior data analyst role. " * 150

# Fake candidate answers. Each parallel request gets a different one.
TURNS = ["I cleaned a messy sales dataset in Excel.", "My biggest weakness is public speaking.",
         "In my internship I built a dashboard in Power BI.", "I would check the data source first."]

async def one(turn):

    """Simulate one interview turn. Returns (time to first token in s, tokens per second)."""

    start, first, n = time.perf_counter(), None, 0


    stream = await client.chat.completions.create(
        model=MODEL, 
        max_tokens=80,      # short reply 1-2 sentence is around 80 tokens
        stream=True,        # stream=True: tokens arrive one by one, which lets us time the first one.
        messages=[{"role": "system", "content": SYSTEM}, {"role": "user", "content": turn}])
    
    async for chunk in stream:

        # Some chunks carry no text, only count real content.
        if chunk.choices and chunk.choices[0].delta.content:
            n += 1
            if first is None:
                first = time.perf_counter() - start  # time to first token
    
    total = time.perf_counter() - start
    
    # Speed = tokens after the first one / time spent after the first one.
    return first, n / max(total - first, 1e-6)


async def watch_memory(stop):
    ''' Fonction to watch the memory at every second during the test'''
    while not stop.is_set():
        print(f"  memory free: {await mac_free_pct()}")
        await asyncio.sleep(1)


###
### Main run
###

async def main(rounds=10, parallel=3):
    
    print(f"Mac memory at start: {await mac_free_pct()}")
    stop = asyncio.Event()
    watcher = asyncio.create_task(watch_memory(stop))
    
    firsts, speeds = [], []
    for r in range(rounds):
        
        # Launch parallel requests at the same time
        results = await asyncio.gather(*(one(TURNS[(r + i) % len(TURNS)]) for i in range(parallel)))
        for f, s in results:
            firsts.append(f)
            speeds.append(s)

    # Memory
    stop.set()
    await watcher

    # percentile
    firsts.sort()

    # get the slowest first token in the 95% percentile
    p95 = firsts[int(0.95 * (len(firsts) - 1))]
    print(f"{parallel} at once, {len(firsts)} replies")
    print(f"first words: median {statistics.median(firsts):.2f} s, slowest 5% {p95:.2f} s")
    print(f"speed per interview: about {statistics.median(speeds):.0f} tokens/s")

# Run the benchmark (defaults: 10 rounds of 3 parallel requests = 30 replies).
asyncio.run(main())
