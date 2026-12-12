// .NET Framework helper packaged alongside the Electron executable, so Store
// operations run with this app's MSIX identity. Updates need no external installer;
// reviews use Microsoft's native, user-controlled rating dialog.
using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using Windows.Foundation;
using Windows.Services.Store;
using System.Windows.Forms;

class StoreUpdater {
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    static readonly object OutputLock = new object();
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern int GetCurrentPackageFullName(ref uint length, StringBuilder name);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern int GetCurrentPackageFamilyName(ref uint length, StringBuilder name);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern int GetPackagesByPackageFamily(string family, ref uint count, IntPtr names, ref uint length, IntPtr buffer);
    [ComImport, Guid("3E68D4BD-7135-4D10-8018-9FB6D9F33FA1"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IInitializeWithWindow { void Initialize(IntPtr window); }

    static void Emit(object value) { lock(OutputLock) { Console.WriteLine(Json.Serialize(value)); Console.Out.Flush(); } }
    static T Wait<T>(IAsyncOperation<T> op) {
        var clock = Stopwatch.StartNew();
        while(op.Status == AsyncStatus.Started) {
            if(clock.Elapsed.TotalSeconds > 45) { op.Cancel(); throw new TimeoutException(); }
            Thread.Sleep(100);
        }
        return op.GetResults();
    }
    static StorePackageUpdateResult WaitProgress(IAsyncOperationWithProgress<StorePackageUpdateResult, StorePackageUpdateStatus> op) {
        // Windows owns transfer policy and cancellation. Never report ready on failure.
        op.Progress = (sender, progress) => Emit(new { status = "downloading", percent = Math.Max(0, Math.Min(100, (int)(progress.TotalDownloadProgress * 100))) });
        var clock = Stopwatch.StartNew();
        while(op.Status == AsyncStatus.Started) {
            if(clock.Elapsed.TotalMinutes > 30) { op.Cancel(); throw new TimeoutException(); }
            Thread.Sleep(200);
        }
        return op.GetResults();
    }
    static string Identity(bool family) {
        uint length = 2048;
        var value = new StringBuilder(2048);
        int error = family ? GetCurrentPackageFamilyName(ref length, value) : GetCurrentPackageFullName(ref length, value);
        if(error != 0) throw new InvalidOperationException("Store updater must run inside the installed app package.");
        return value.ToString();
    }
    static int Review(IntPtr owner) {
        int exitCode = 1;
        Exception failure = null;
        var thread = new Thread(() => {
            try {
                var context = StoreContext.GetDefault();
                ((IInitializeWithWindow)(object)context).Initialize(owner);
                var operation = context.RequestRateAndReviewAppAsync();
                var clock = Stopwatch.StartNew();
                while(operation.Status == AsyncStatus.Started) {
                    Application.DoEvents();
                    if(clock.Elapsed.TotalMinutes > 4) { operation.Cancel(); throw new TimeoutException(); }
                    Thread.Sleep(25);
                }
                var result = operation.GetResults();
                if(result.Status == StoreRateAndReviewStatus.Succeeded) {
                    Emit(new { status = "reviewed" }); exitCode = 0;
                } else if(result.Status == StoreRateAndReviewStatus.CanceledByUser) {
                    Emit(new { status = "cancelled" }); exitCode = 0;
                } else {
                    throw new InvalidOperationException("Microsoft Store could not open the review dialog.");
                }
            } catch(Exception error) { failure = error; }
        });
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        thread.Join();
        if(failure != null) throw failure;
        return exitCode;
    }
    static bool HasNewerVersion(string family, Version previous) {
        uint count = 0, length = 0;
        int error = GetPackagesByPackageFamily(family, ref count, IntPtr.Zero, ref length, IntPtr.Zero);
        if(error != 122 || count == 0) return false;
        var names = Marshal.AllocHGlobal((int)count * IntPtr.Size);
        var buffer = Marshal.AllocHGlobal((int)length * 2);
        try {
            if(GetPackagesByPackageFamily(family, ref count, names, ref length, buffer) != 0) return false;
            for(int i = 0; i < count; i++) {
                string name = Marshal.PtrToStringUni(Marshal.ReadIntPtr(names, i * IntPtr.Size));
                Version version;
                if(name != null && name.Split('_').Length > 1 && Version.TryParse(name.Split('_')[1], out version) && version > previous) return true;
            }
            return false;
        } finally { Marshal.FreeHGlobal(names); Marshal.FreeHGlobal(buffer); }
    }
    // Copied outside WindowsApps before launch: survives package replacement.
    // Only relaunch after the parent exits AND a newer version is registered.
    static int Watch(string[] args) {
        int pid = int.Parse(args[1]);
        string family = args[2];
        if(!System.Text.RegularExpressions.Regex.IsMatch(family, @"^[A-Za-z0-9.-]+_[A-Za-z0-9]+$")) throw new ArgumentException("Invalid package family.");
        var version = new Version(args[3]);
        var clock = Stopwatch.StartNew();
        while(clock.Elapsed.TotalMinutes < 35) {
            bool running;
            try { running = !Process.GetProcessById(pid).HasExited; } catch(ArgumentException) { running = false; }
            if(!running && HasNewerVersion(family, version)) {
                Process.Start(new ProcessStartInfo("explorer.exe", "shell:AppsFolder\\" + family + "!MyLecture") { UseShellExecute = false, CreateNoWindow = true });
                return 0;
            }
            Thread.Sleep(1000);
        }
        return 1;
    }
    [MTAThread]
    static int Main(string[] args) {
        try {
            if(args.Length > 0 && args[0] == "watch") return Watch(args);
            if(args.Length == 0 || !new[] { "check", "download", "install", "review" }.Contains(args[0])) throw new ArgumentException("Invalid Store updater command.");
            string fullName = Identity(false), family = Identity(true);
            if(args[0] == "review") {
                if(args.Length < 2 || args[1] == "0") throw new ArgumentException("An app window is required for a review.");
                return Review(new IntPtr(long.Parse(args[1])));
            }
            var context = StoreContext.GetDefault();
            // Only the main application package controls our restart/version.
            var updates = Wait(context.GetAppAndOptionalStorePackageUpdatesAsync())
                .Where(update => update.Package.Id.Name == fullName.Split('_')[0]).ToList();
            if(args[0] == "check") {
                Emit(new { status = updates.Count > 0 ? "available" : "latest", family = family, packageVersion = fullName.Split('_')[1], canDownloadSilently = context.CanSilentlyDownloadStorePackageUpdates });
                return 0;
            }
            if(updates.Count == 0) { Emit(new { status = "latest" }); return 0; }
            bool silent = context.CanSilentlyDownloadStorePackageUpdates;
            if(args[0] == "download" && !silent) { Emit(new { status = "available" }); return 0; }
            if(args[0] == "install" && !silent) {
                if(args.Length < 2) throw new InvalidOperationException("An app window is required to authorize this update.");
                ((IInitializeWithWindow)(object)context).Initialize(new IntPtr(long.Parse(args[1])));
            }
            var operation = args[0] == "download" ? context.TrySilentDownloadStorePackageUpdatesAsync(updates) :
                silent ? context.TrySilentDownloadAndInstallStorePackageUpdatesAsync(updates) : context.RequestDownloadAndInstallStorePackageUpdatesAsync(updates);
            var result = WaitProgress(operation);
            if(result.OverallState != StorePackageUpdateState.Completed) throw new InvalidOperationException("Store update did not complete: " + result.OverallState);
            Emit(new { status = args[0] == "download" ? "ready" : "installed" });
            return 0;
        } catch(Exception error) {
            Emit(new { status = "error", message = error is InvalidOperationException || error is ArgumentException ? error.Message : "Windows could not complete the Store update (0x" + error.HResult.ToString("X8") + "). Please retry.", code = error.HResult });
            return 1;
        }
    }
}
