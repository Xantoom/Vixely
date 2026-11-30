use crate::Error;
use crossbeam_channel::Sender;
use std::num::NonZeroU8;
#[cfg_attr(target_arch = "wasm32", allow(unused_imports))] // Vixely: unused without threads.
use std::panic::catch_unwind;
#[cfg_attr(all(target_arch = "wasm32", not(feature = "threads")), allow(unused_imports))] // Vixely: unused without threads.
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};

#[inline]
pub fn new_channel<P, C, M, R>(num_threads: NonZeroU8, name: &str, producer: P, mut consumer: C) -> Result<R, Error> where
    M: Send,
    C: Clone + Send + FnMut(M) -> Result<(), Error> + std::panic::UnwindSafe,
    P: FnOnce(Sender<M>) -> Result<R, Error>,
{
    // Vixely: with wasm-bindgen-rayon, fan out queued items across the rayon thread pool.
    #[cfg(all(target_arch = "wasm32", feature = "threads"))]
    {
        use rayon::iter::{IntoParallelIterator, ParallelIterator};
        let _ = name;
        let (s, r) = crossbeam_channel::unbounded();
        let res = producer(s)?;
        let workers = usize::from(num_threads.get()).min(rayon::current_num_threads().max(1));
        if workers <= 1 {
            for m in r {
                consumer(m)?;
            }
            return Ok(res);
        }
        let failed = AtomicBool::new(false);
        let tasks: Vec<_> = (0..workers).map(|_| (consumer.clone(), r.clone())).collect();
        drop(consumer);
        tasks.into_par_iter().try_for_each(|(mut consumer, r)| {
            for m in r {
                if failed.load(Relaxed) {
                    break;
                }
                if let Err(e) = consumer(m) {
                    failed.store(true, Relaxed);
                    return Err(e);
                }
            }
            Ok(())
        })?;
        return Ok(res);
    }
    // Vixely: without threads, the producer fills the channel, then the consumer drains it.
    #[cfg(all(target_arch = "wasm32", not(feature = "threads")))]
    {
        let _ = (num_threads, name);
        let (s, r) = crossbeam_channel::unbounded();
        let res = producer(s)?;
        for m in r {
            consumer(m)?;
        }
        return Ok(res);
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let (s, r) = crossbeam_channel::bounded(2);
        new_scope(num_threads, name, move || producer(s),
            move |should_abort| {
                for m in r {
                    if should_abort.load(Relaxed) {
                        break;
                    }
                    consumer(m)?;
                }
                Ok(())
            })
    }
}

pub fn new_scope<P, C, R>(num_threads: NonZeroU8, name: &str, waiter: P, consumer: C) -> Result<R, Error> where
    C: Clone + Send + FnOnce(&AtomicBool) -> Result<(), Error> + std::panic::UnwindSafe,
    P: FnOnce() -> Result<R, Error>,
{
    let failed = &AtomicBool::new(false);
    // Vixely: with wasm-bindgen-rayon, run clones of `consumer` across the rayon thread pool,
    // drop the original sender-holding closure so channels close, then collect in `waiter`.
    #[cfg(all(target_arch = "wasm32", feature = "threads"))]
    {
        use rayon::iter::{IntoParallelIterator, ParallelIterator};
        let _ = name;
        let workers = usize::from(num_threads.get()).min(rayon::current_num_threads().max(1));
        if workers <= 1 {
            consumer(failed)?;
            return waiter();
        }
        let tasks: Vec<_> = (0..workers).map(|_| consumer.clone()).collect();
        drop(consumer);
        let res = tasks.into_par_iter().try_for_each(|consumer| {
            let res = consumer(failed);
            if res.is_err() {
                failed.store(true, Relaxed);
            }
            res
        });
        res?;
        return waiter();
    }
    // Vixely: without threads, one consumer does all the work, then the waiter collects its results.
    #[cfg(all(target_arch = "wasm32", not(feature = "threads")))]
    {
        let _ = (num_threads, name);
        consumer(failed)?;
        return waiter();
    }
    #[cfg(not(target_arch = "wasm32"))]
    std::thread::scope(move |scope| {
        let thread = move || {
            catch_unwind(move || consumer(failed))
                .map_err(|_| Error::ThreadSend).and_then(|x| x)
                .map_err(|e| {
                    failed.store(true, Relaxed);
                    e
                })
        };
        let handles = std::iter::repeat(thread).enumerate()
            .take(num_threads.get().into())
            .map(move |(n, thread)| {
                std::thread::Builder::new().name(format!("{name}{n}")).spawn_scoped(scope, thread)
            })
            .collect::<Result<Vec<_>, _>>()
            .map_err(move |_| {
                failed.store(true, Relaxed);
                Error::ThreadSend
            })?;

        let res = waiter().map_err(|e| {
            failed.store(true, Relaxed);
            e
        });
        handles.into_iter().try_for_each(|h| h.join().map_err(|_| Error::ThreadSend)?)?;
        res
    })
}
