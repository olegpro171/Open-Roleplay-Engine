# POSIX source launchers need ownership before a private Node runtime exists.
# The public process waits for a separate guardian. Even SIGKILL of the public
# PID leaves a process able to stop its own group and release the kernel lease.
use strict;
use warnings;
use Errno qw(EAGAIN EWOULDBLOCK EEXIST EINTR ESRCH);
use Fcntl qw(:DEFAULT :flock O_NOFOLLOW);
use File::Temp qw(tempdir);
use POSIX qw(:sys_wait_h SIGCHLD SA_NOCLDSTOP _exit setpgid tcgetpgrp tcsetpgrp);
use Time::HiRes qw(time sleep);

my ($operation, $home, @command) = @ARGV;
die "Invalid ORE lease invocation.\n" unless @command && $home =~ m{^/} && $operation =~ /^(checkout|build|compile|recover|run)$/;
my $cache = "$home/cache";
my $public = $$;
my $public_group = getpgrp(0);
my $signal = 0;
$SIG{HUP} = sub { $signal ||= 1 };
$SIG{INT} = sub { $signal ||= 2 };
$SIG{TERM} = sub { $signal ||= 15 };
my $guardian = fork();
die "Cannot start the ORE supervisor: $!\n" unless defined $guardian;
if ($guardian) {
    my $forwarded = 0;
    while (1) {
        if ($signal && !$forwarded) { kill 'TERM', $guardian; $forwarded = 1; }
        my $done = waitpid($guardian, WNOHANG);
        if ($done == 0) { sleep 0.05; next; }
        next if $done < 0 && $! == EINTR;
        exit(128 + $signal) if $signal;
        exit($done < 0 ? 1 : status_code($?));
    }
}

# Closing a terminal or killing a foreground job can signal the complete
# public process group. Its guardian must survive to drain the worker group.
setpgid(0, 0) == 0 or die "Cannot isolate the ORE guardian: $!\n";

my $russian = ($ENV{ORE_LAUNCH_LANGUAGE} // $ENV{LC_ALL} // $ENV{LANG} // '') =~ /^ru/;
my @leases;
my $failure = 1;
sub busy {
    my ($name, $legacy) = @_;
    $failure = 75;
    if ($legacy) {
        die $russian ? "Сохранена прежняя блокировка cache/$name.lock. Проверьте, остановлены ли все процессы ORE.\n"
                     : "Existing cache/$name.lock was preserved. Verify that all older launchers and workers have stopped.\n";
    }
    die $russian ? "Другая сессия ORE удерживает cache/$name.lock.\n" : "Another launcher owns cache/$name.lock.\n";
}
sub clean_marker {
    my ($name, $target) = @_;
    my $marker = "$cache/$name.lock";
    die "Unexpected ORE ownership marker $marker.\n" unless (readlink($marker) // '') eq $target;
    my $dir = "$cache/$target";
    die "Invalid ORE ownership directory $dir.\n" if -l $dir || (-e $dir && !-d $dir);
    for my $file ($name eq 'checkout' ? qw(failure restart reopen-message press-enter) : ()) {
        unlink "$dir/$file" or die "Cannot clear $dir/$file: $!\n" if -f "$dir/$file";
    }
    rmdir $dir or die "Cannot clear $dir: $!\n" if -d $dir;
    unlink $marker or die "Cannot clear $marker: $!\n";
}
sub acquire {
    my ($name) = @_;
    my $path = "$cache/$name.lease";
    sysopen(my $fd, $path, O_RDWR | O_CREAT | O_NOFOLLOW, 0600) or die "Cannot open ORE lease $path: $!\n";
    -f $fd or die "Invalid ORE lease: $path\n";
    my $deadline = time + 7;
    while (!flock($fd, LOCK_EX | LOCK_NB)) {
        die "Cannot lock $path: $!\n" unless $! == EAGAIN || $! == EWOULDBLOCK;
        # A previous public launcher can already be dead while its guardian
        # is reaping workers. Only the kernel may grant the next ownership.
        seek($fd, 0, 0);
        my $owner = <$fd> // '';
        busy($name, 0) unless $owner =~ /^(\d+)\n$/ && !kill(0, $1) && $! == ESRCH && time < $deadline;
        die "ORE launch cancelled.\n" if $signal || getppid() != $public;
        sleep 0.05;
    }
    truncate($fd, 0) && seek($fd, 0, 0) && syswrite($fd, "$public\n") or die "Cannot record ORE ownership at $path: $!\n";
    my $marker = "$cache/$name.lock";
    if (-l $marker) {
        my $previous = readlink($marker) // '';
        die "Invalid ORE ownership marker $marker.\n" unless $previous =~ /^\.ore-$name-[A-Za-z0-9_]{8}$/;
        clean_marker($name, $previous);
    } elsif (-d $marker) { busy($name, 1); }
    elsif (-e $marker) { die "Invalid ORE ownership marker $marker.\n"; }
    my $dir = tempdir(".ore-$name-XXXXXXXX", DIR => $cache);
    my ($target) = $dir =~ m{/([^/]+)$};
    unless (symlink($target, $marker)) {
        my $error = 0 + $!;
        rmdir $dir;
        busy($name, 1) if $error == EEXIST && -d $marker;
        die "Cannot publish ORE ownership marker $marker: " . POSIX::strerror($error) . "\n";
    }
    push @leases, [$name, $target, $fd];
}
sub status_code { return ($_[0] & 127) ? 128 + ($_[0] & 127) : $_[0] >> 8; }
sub live_workers {
    my ($group) = @_;
    return 0 unless kill 0, -$group;
    # Some container init processes leave orphaned zombies unreaped. Zombies
    # cannot touch the installation. Do not wait on their continued PID entries.
    open my $ps, '-|', '/bin/ps', '-ax', '-o', 'pgid=', '-o', 'stat=' or die "Cannot inspect ORE workers: $!\n";
    my $live = 0;
    while (<$ps>) { $live = 1 if /^\s*\Q$group\E\s+([^Z\s])/; }
    close $ps or die "Cannot verify ORE worker shutdown.\n";
    return $live;
}
sub run_group {
    # Keep the group leader's PID reserved until the group is quiescent. A
    # signal sent after reaping the leader could hit a newly reused group ID.
    my $worker_done = 0;
    my $action = POSIX::SigAction->new(sub { $worker_done = 1 }, POSIX::SigSet->new(), SA_NOCLDSTOP);
    POSIX::sigaction(SIGCHLD, $action) or die "Cannot monitor ORE child exit: $!\n";
    pipe(my $read, my $write) or die "Cannot prepare ORE worker: $!\n";
    my $worker = fork();
    die "Cannot start ORE worker: $!\n" unless defined $worker;
    if (!$worker) {
        close $write;
        setpgid(0, 0) == 0 or _exit(1);
        $SIG{$_} = 'DEFAULT' for qw(HUP INT TERM TTOU TTIN PIPE CHLD);
        my $byte;
        _exit(1) unless sysread($read, $byte, 1);
        close $read;
        # A forced loss of the guardian itself cannot make the OS lease
        # available to another build while the directly owned worker lives.
        for my $lease (@leases) {
            fcntl($lease->[2], F_SETFD, 0) or _exit(1);
        }
        if ($operation eq 'recover') {
            # Keep a copy across exec so recovery can verify its *own* lease.
            my $fd = $leases[0][2];
            POSIX::dup2(fileno($fd), 9) == 9 or _exit(1);
            $ENV{ORE_LAUNCH_RECOVERY_PID} = $$;
        }
        exec { $command[0] } @command or die "Cannot run $command[0]: $!\n";
    }
    close $read;
    setpgid($worker, $worker);
    my $foreground = -t STDIN && -t STDOUT ? tcgetpgrp(fileno(STDIN)) : -1;
    my $has_terminal = defined($foreground) && $foreground >= 0 && $foreground == $public_group;
    local $SIG{TTOU} = 'IGNORE';
    local $SIG{PIPE} = 'IGNORE';
    tcsetpgrp(fileno(STDIN), $worker) if $has_terminal;
    syswrite($write, '1'); close $write;
    my $deadline;
    while (1) {
        $signal ||= 15 if getppid() != $public;
        last if $worker_done && !live_workers($worker);
        if (($signal || $worker_done) && !$deadline) {
            kill 'TERM', -$worker;
            $deadline = time + 5;
        }
        if (defined $deadline && time >= $deadline) { kill 'KILL', -$worker; }
        sleep 0.05;
    }
    waitpid($worker, 0) == $worker or die "Cannot collect ORE worker status: $!\n";
    my $status = status_code($?);
    tcsetpgrp(fileno(STDIN), $foreground) if $has_terminal && (tcgetpgrp(fileno(STDIN)) // -1) == $worker;
    return $signal ? 128 + $signal : $status;
}

my ($stage, @stage_identity);
my ($message, $prompt) = ('', '');
my $result = eval {
    die "Invalid ORE cache directory $cache.\n" unless -d $cache && !-l $cache;
    if ($operation eq 'recover') { acquire('build'); acquire('update'); }
    elsif ($operation eq 'compile') {
        acquire('build');
        $stage = tempdir('build.XXXXXXXX', DIR => $cache);
        @stage_identity = lstat $stage;
        $ENV{ORE_LAUNCH_BUILD_STAGE} = $stage;
    } elsif ($operation ne 'run') { acquire($operation); }
    if ($operation eq 'checkout' && (-e "$cache/build.lock" || -l "$cache/build.lock")) {
        # Distinguish an active older builder from a marker left by our own
        # dead guardian. Acquiring the kernel lock is the only stale proof.
        acquire('build');
        my $probe = pop @leases;
        clean_marker($probe->[0], $probe->[1]);
        close $probe->[2];
    }
    my $status = $signal || getppid() != $public ? 143 : run_group();
    if ($operation eq 'checkout') {
        for my $pair (['reopen-message', \$message], ['press-enter', \$prompt]) {
            my $path = "$cache/checkout.lock/$pair->[0]";
            if (-f $path) { open my $in, '<', $path or die "Cannot read $path: $!\n"; local $/; ${$pair->[1]} = <$in>; }
        }
    }
    $status;
};
if ($@) { print STDERR $@; $result = $failure; }
# A killed pipeline can lose its shell EXIT trap. Only the guardian that
# allocated this exact directory may finish the interrupted builder's cleanup.
if (defined $stage && ($signal || $result >= 128)) {
    my @now = lstat $stage;
    if (@now && @stage_identity && $now[0] == $stage_identity[0] && $now[1] == $stage_identity[1] && -d _ && !-l _) {
        system('/bin/rm', '-rf', '--', $stage) == 0 or warn "Could not clear interrupted ORE build stage $stage.\n";
    }
}
for my $lease (reverse @leases) {
    eval { clean_marker($lease->[0], $lease->[1]); };
    if ($@) { print STDERR $@; $result ||= 75; }
    close $lease->[2];
}
if ($message ne '' && !$signal && getppid() == $public) {
    local $SIG{TTOU} = 'IGNORE';
    $| = 1;
    print $message, $prompt;
    # The worker returned the terminal to the public group. A guardian in its
    # own group must acquire the foreground before reading the restart prompt.
    if ($prompt ne '' && (tcgetpgrp(fileno(STDIN)) // -1) == $public_group) {
        my $group = getpgrp(0);
        if (tcsetpgrp(fileno(STDIN), $group) == 0) {
            while (!$signal && getppid() == $public) {
                my $bits = '';
                vec($bits, fileno(STDIN), 1) = 1;
                if (select($bits, undef, undef, 0.1) > 0) { scalar <STDIN>; last; }
            }
            tcsetpgrp(fileno(STDIN), $public_group) if (tcgetpgrp(fileno(STDIN)) // -1) == $group;
        }
    }
}
exit($signal ? 128 + $signal : $result);
