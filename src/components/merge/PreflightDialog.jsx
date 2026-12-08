import { motion, AnimatePresence } from 'framer-motion';
import useDialogA11y from '../../utils/useDialogA11y.js';
import { API_BASE_URL, authenticatedFetch } from '../../config/api.js';
import { userSafe } from '../../utils/apiError.js';

// YouTube refusing our requests says nothing about the video, so it is stated
// once in the heading instead of on every row.
const BLOCKED = 'YOUTUBE_REQUEST_BLOCKED';

export const preflightCopy = (pfData) => {
  const notReady = Object.values(pfData?.sources || {}).filter((s) => !s.ready);
  const allBlocked = notReady.length > 0 && notReady.every((s) => s.error_code === BLOCKED);
  return {
    title: allBlocked ? "We couldn't check these videos" : "Some videos can't be summarized",
    note: allBlocked
      ? 'YouTube is limiting requests right now. Nothing has been started. Try again in a few minutes.'
      : pfData?.ready_count > 0
        ? 'Nothing has been started. Continue with the videos that are ready, or pick others.'
        : 'Nothing has been started. Pick other videos to summarize.',
    rowStatus: (info) =>
      info.ready ? 'Ready' : info.error_code === BLOCKED ? 'Not checked' : userSafe(info.error, 'No captions found'),
  };
};

// Checks that each selected video has a usable transcript before a job is
// started. Returns { unauthorized } on 401, { blocked: data } when some videos
// cannot be used, or {} to go ahead. A failed check does not stop the job: the
// job does its own transcript recovery and reports what it could not use.
export async function checkSources(videoIds) {
  if (videoIds.length < 2) return {};
  const res = await authenticatedFetch(`${API_BASE_URL}/api/v1/merge/preflight`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ video_ids: videoIds }),
  });
  if (res.status === 401) return { unauthorized: true };
  if (!res.ok) {
    console.warn(`Transcript check failed (HTTP ${res.status}); starting the summary without it`);
    return {};
  }
  const data = await res.json();
  if (!data.can_merge || data.unavailable_video_ids?.length > 0) return { blocked: data };
  return {};
}

const PreflightDialog = ({ data, titleFor, onCancel, onContinue }) => {
  const ref = useDialogA11y(Boolean(data), onCancel);
  const copy = preflightCopy(data);
  return (
    <AnimatePresence>
      {data && (
        <motion.div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
        >
          <motion.div
            ref={ref}
            role="dialog"
            aria-modal="true"
            aria-labelledby="preflight-title"
            tabIndex={-1}
            data-testid="preflight-failure-modal"
            className="w-full max-w-lg bg-dark-900 border border-dark-700 rounded-2xl p-6 shadow-2xl space-y-5"
            initial={{ scale: 0.95, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.95, opacity: 0 }}
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-500/20 text-amber-400 flex items-center justify-center text-xl font-bold" aria-hidden="true">
                ⚠️
              </div>
              <div>
                <h3 id="preflight-title" className="text-lg font-bold text-white">{copy.title}</h3>
                <p className="text-xs text-dark-400">{copy.note}</p>
              </div>
            </div>

            <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
              {Object.entries(data.sources || {}).map(([vid, info]) => (
                <div
                  key={vid}
                  className={`p-3 rounded-xl border flex items-center justify-between text-xs ${
                    info.ready
                      ? 'bg-green-500/10 border-green-500/30 text-green-300'
                      : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
                  }`}
                >
                  <div className="truncate mr-2 font-medium min-w-0 flex-1">
                    {info.ready ? '✓ ' : '✗ '} {titleFor(vid) || 'Untitled video'}
                  </div>
                  {/* A long reason wraps instead of squeezing out the title. */}
                  <div className="text-[11px] opacity-80 max-w-[55%] text-right">
                    {copy.rowStatus(info)}
                  </div>
                </div>
              ))}
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                data-testid="preflight-cancel-btn"
                onClick={onCancel}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-dark-800 hover:bg-dark-700 text-dark-300 hover:text-white border border-dark-600 transition cursor-pointer"
              >
                Cancel
              </button>
              {data.ready_count > 0 && (
                <button
                  type="button"
                  data-testid="proceed-partial-merge-btn"
                  onClick={onContinue}
                  className="px-4 py-2 rounded-xl text-xs font-semibold bg-accent-600 hover:bg-accent-500 text-white shadow-lg transition cursor-pointer"
                >
                  Continue with {data.ready_count} video{data.ready_count > 1 ? 's' : ''}
                </button>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};

export default PreflightDialog;
